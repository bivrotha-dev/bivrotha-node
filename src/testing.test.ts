import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { ADMIN_OPERATIONS, type AdminOperationId } from "./admin.gen.js";
import type { ProfileChange } from "./index.js";
import { ROUTES } from "./routes.gen.js";
import {
  type BivrothaMatchers,
  createTestClient,
  expectNoPlanViolations,
  loadFixture,
  matchers,
  memoryAdmin,
  memoryEdge,
  PlanViolationError,
  type RecordedFixture,
  replay,
  webhookDelivery,
} from "./testing.js";
import { constructEvent } from "./webhook.js";
import { SAMPLE_WEBHOOKS, WEBHOOK_SUCCESSORS, type WebhookType } from "./webhooks.gen.js";

type Events = { signup: { plan: string }; login: Record<string, never> };

it("records events and asserts on them", async () => {
  const t = createTestClient<Events>({
    trackingPlan: { signup: { required: ["plan"], properties: { plan: "string" } }, login: {} },
  });
  await t.client.track("signup", { plan: "pro" }, { accountId: "a" });
  await t.expectTracked("signup", { plan: "pro" });
  await t.expectNotTracked("login");
  await expect(t.expectTracked("signup", { plan: "free" })).rejects.toThrow(/sent: signup/);
});

it("serves profiles and segments", async () => {
  const t = createTestClient();
  t.edge.profiles.u = { traits: { plan: "pro" } };
  t.edge.segments.vip = ["u"];
  expect(await t.client.profile("u", { purpose: "personalization" })).toMatchObject({
    known: true,
    traits: { plan: "pro" },
  });
  expect(await t.client.segments.isMember("vip", "u")).toEqual({ member: true });
  expect(await t.client.segments.isMember("vip", "x")).toEqual({ member: false });
});

it("injected failures are retried", async () => {
  const t = createTestClient({ flushAt: 1 });
  t.edge.failNext(503);
  await t.client.track("a", {});
  await t.expectTracked("a");
  expect(t.edge.requests.filter((r) => r.path === "/v1/events")).toHaveLength(2);
});

const FIXTURE: RecordedFixture = {
  version: 1,
  recordedAt: "2026-12-19T10:00:00Z",
  subject: "subject_1",
  events: [
    {
      eventId: "00000000-0000-4000-8000-000000000001",
      eventName: "signup",
      occurredAt: "2000-01-01T00:00:00Z",
      subject: { accountId: "account_1" },
      attributes: { plan: "pro" },
    },
  ],
  profile: { traits: { plan: "pro" } },
  flags: [
    {
      key: "new-nav",
      enabled: true,
      default_variant: "on",
      variants: [{ key: "on", weight: 100, value: true }],
    } as never,
  ],
  segments: ["vip"],
  recommendations: [{ slot: "home", items: [{ itemId: "sku-1" }] }],
};

it("loads a recorded fixture and replays its events with their ids and times", async () => {
  const t = createTestClient<Events>();
  t.edge.load(loadFixture(FIXTURE));
  expect(await replay(t.client, FIXTURE)).toBe(1);
  const [sent] = await t.tracked("signup", { plan: "pro" });
  expect(sent).toMatchObject({
    eventId: "00000000-0000-4000-8000-000000000001",
    occurredAt: "2000-01-01T00:00:00Z",
  });
  expect(await t.client.profile("subject_1", { purpose: "personalization" })).toMatchObject({
    known: true,
    traits: { plan: "pro" },
  });
  expect(await t.client.segments.isMember("vip", "subject_1")).toEqual({ member: true });
  expect(t.edge.flags.map((f) => f.key)).toEqual(["new-nav"]);
  expect((t.edge.recommendations as Record<string, unknown[]>).home).toEqual([{ itemId: "sku-1" }]);
});

it("refuses a file that is not a recorded fixture", () => {
  expect(() => loadFixture({ events: [] } as never)).toThrow(/recorded fixture/);
});

describe("fixtures per route (DX-40)", () => {
  it("has a fixture for every route in routes.gen.ts", async () => {
    const edge = memoryEdge();
    const have = edge.fixtureRoutes();
    const missing = Object.keys(ROUTES).filter((r) => !have.includes(r));
    expect(missing, `routes without a fixture: ${missing.join(", ")}`).toEqual([]);
    // and the dispatcher reaches each one by its path
    for (const [name, tpl] of Object.entries(ROUTES)) {
      const path = tpl.replace(/\{\w+\}/g, "x");
      // eventFate and eventDelete share a path: the method tells them apart
      const method = name === "eventDelete" ? "DELETE" : "GET";
      const res = await edge.fetch(`https://e${path}`, { method });
      expect(res.headers.get("x-bivrotha-fixture"), path).toBe(name);
      await res.body?.cancel();
    }
  });

  it("recommendations: a value or a function of the request", async () => {
    const t = createTestClient();
    t.edge.recommendations = { items: [{ id: "sku_1", score: 0.9 }] };
    expect((await t.client.recommend({ subject: "u1" })).items[0]).toMatchObject({ id: "sku_1" });
    t.edge.recommendations = (req) => ({ items: [{ id: `for_${req.subject}` }] });
    expect((await t.client.recommend({ subject: "u2" })).items[0]).toMatchObject({ id: "for_u2" });
    expect(t.edge.requests.at(-1)?.headers.authorization).toBe("Bearer test");
  });

  it("lookalike and lookalikeScore", async () => {
    const t = createTestClient();
    t.edge.lookalike = { status: "no_consent" };
    t.edge.lookalikeScore = (req) => ({ status: "ok", score: req.seed === "vip" ? 0.8 : 0.1 });
    expect(await t.client.lookalike({})).toEqual({ status: "no_consent" });
    expect(await t.client.lookalikeScore("vip")).toMatchObject({ score: 0.8 });
  });

  it("features, preferences (with history) and consent", async () => {
    const t = createTestClient();
    t.edge.features.u1 = { ltv: 120, churn_risk: 0.2 };
    const f = (await t.client.features("u1", ["ltv"], { purpose: "personalization" })) as {
      features: { key: string; value: number }[];
    };
    expect(f.features.map((x) => x.key)).toEqual(["ltv"]);

    await t.client.preferences.set("u1", { color: "red" });
    await t.client.preferences.set("u1", { color: "blue" });
    expect(t.edge.preferences.u1).toEqual({ color: "blue" });
    expect((await t.client.preferences.get("u1")).preferences.color).toMatchObject({
      value: "blue",
    });
    expect(t.edge.preferenceHistory.u1?.map((h) => h.previous)).toEqual([null, "red"]);
    expect((await t.client.preferences.history("u1")).history).toHaveLength(2);
    expect((await t.client.preferences.clear("u1")).cleared).toBe(1);

    expect((await t.client.consent.get("u1")).found).toBe(false);
    await t.client.consent.set("u1", ["analytics", "personalization"], { deny: ["advertising"] });
    expect(await t.client.consent.get("u1")).toMatchObject({
      found: true,
      purposes: ["analytics", "personalization"],
      denied: ["advertising"],
    });
    await t.client.consent.revoke("u1", ["analytics"]);
    expect((await t.client.consent.get("u1")).purposes).toEqual(["personalization"]);
    t.edge.consent.u2 = { purposes: ["analytics"] };
    expect((await t.client.consent.get("u2")).purposes).toEqual(["analytics"]);
  });

  it("eventFates default to stored for events the edge holds", async () => {
    const t = createTestClient({ flushAt: 1 });
    await t.client.track("a", {});
    await t.client.flush();
    const id = t.edge.events[0]?.eventId ?? "";
    expect(await t.client.events.get(id)).toMatchObject({ id, status: "stored" });
    t.edge.eventFates.bad = { id: "bad", status: "quarantined", reason: "schema:x" as never };
    expect((await t.client.events.fates([id, "bad", "nope"])).unknown).toEqual(["nope"]);
    expect((await t.client.events.fates(["bad"])).events[0]?.status).toBe("quarantined");
    await expect(t.client.events.get("nope")).rejects.toMatchObject({ status: 404 });
  });

  it("groups, messages and prediction scores", async () => {
    const t = createTestClient();
    await t.client.setGroup("store_1", { kind: "store", traits: { region: "west" } });
    expect(await t.client.getGroup("store_1")).toMatchObject({
      kind: "store",
      traits: { region: "west" },
    });
    t.edge.messages.u1 = [{ id: "m1", template: "welcome" }];
    const res = await t.edge.fetch(`https://e${ROUTES.messages.replace("{subject}", "u1")}`);
    const m = (await res.json()) as { messages: unknown[] };
    expect(m.messages).toHaveLength(1);
    t.edge.predictionScores.churn = { u1: 0.7 };
    expect((await t.client.scores("churn", ["u1", "u2"])).scores.map((s) => s.status)).toEqual([
      "scored",
      "not_scored",
    ]);
  });

  it("changes page by cursor and stream live", async () => {
    const t = createTestClient();
    const ch = (id: number): ProfileChange => ({
      id,
      subject: "u1",
      at: "2026-12-19T00:00:00Z",
      kind: "audience_entered",
      detail: { audienceId: "a" },
    });
    t.edge.changes = [ch(1), ch(2), ch(3)];
    const page = await t.client.changes({ after: "1", limit: 1 });
    expect(page.changes.map((c) => c.id)).toEqual([2]);
    expect(page.next).toBe("2");

    const ctl = new AbortController();
    const seen: number[] = [];
    const done = (async () => {
      for await (const c of t.client.changeStream({ after: "2", signal: ctl.signal })) {
        seen.push(c.id);
        if (seen.length === 2) ctl.abort();
      }
    })();
    await vi.waitFor(() => expect(seen).toEqual([3]));
    t.edge.emitChange(ch(4));
    await done;
    expect(seen).toEqual([3, 4]);
  });

  it("emitFlags reaches an open flag stream", async () => {
    const edge = memoryEdge();
    edge.flags = [];
    const ctl = new AbortController();
    const res = await edge.fetch(`https://e${ROUTES.flagsStream}`, { signal: ctl.signal });
    const reader = res.body?.getReader();
    const dec = new TextDecoder();
    expect(dec.decode((await reader?.read())?.value)).toContain("event: flags");
    edge.emitFlags([{ key: "f" } as never]);
    expect(dec.decode((await reader?.read())?.value)).toContain('"key":"f"');
    ctl.abort();
  });
});

describe("memoryAdmin", () => {
  it("answers by operationId, by template and by exact path; 404 no_fixture otherwise", async () => {
    const m = memoryAdmin();
    m.on("GET /flags/{key}", (c) => ({ key: c.path.split("/").pop() }));
    expect(await m.admin.request("GET", "/flags/nav")).toEqual({ key: "nav" });
    expect(m.requests[0]).toMatchObject({ method: "GET", path: "/flags/nav" });
    m.on("GET /flags/old", { key: "exact" });
    expect(await m.admin.request("GET", "/flags/old")).toBeDefined();
    const err = await m.admin.request("GET", "/orgs").catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 404, code: "no_fixture" });
    m.failNext(503);
    await expect(m.admin.request("GET", "/flags/nav")).rejects.toMatchObject({ status: 503 });
  });

  it("resolves operations through adminOpOf", async () => {
    const m = memoryAdmin();
    const [id] = Object.keys(ADMIN_OPERATIONS) as AdminOperationId[];
    if (!id) throw new Error("no admin operations");
    const [method, tpl] = ADMIN_OPERATIONS[id];
    m.on(id, { ok: id });
    expect(await m.admin.request(method, tpl.replace(/\{\w+\}/g, "x"))).toEqual({ ok: id });
    expect(m.requests[0]?.operationId).toBe(id);
  });
});

describe("matchers", () => {
  expect.extend(matchers);
  it("toHaveTracked, toHaveCalled and toHaveRecommended on a kit", async () => {
    const t = createTestClient();
    await t.client.track("purchase", { order_id: "o1", total: 5 });
    await t.client.recommend({ subject: "u1", slot: "home" });
    await (expect(t) as unknown as BivrothaMatchers<void>).toHaveTracked("purchase", {
      order_id: "o1",
    });
    await (expect(t) as unknown as { not: BivrothaMatchers<void> }).not.toHaveTracked("purchase", {
      order_id: "o2",
    });
    (expect(t) as unknown as BivrothaMatchers<void>).toHaveRecommended("home");
    (expect(t) as unknown as { not: BivrothaMatchers<void> }).not.toHaveRecommended("cart");
    (expect(t.edge) as unknown as BivrothaMatchers<void>).toHaveCalled("recommend", {
      subject: "u1",
    });
    (expect(t.edge) as unknown as BivrothaMatchers<void>).toHaveCalled("POST /v1/recommend");
    (expect(t.edge) as unknown as { not: BivrothaMatchers<void> }).not.toHaveCalled(
      "GET /v1/recommend",
    );
  });

  it("toHaveCalled on the Admin double", async () => {
    const m = memoryAdmin();
    m.on("GET /flags/{key}", {});
    await m.admin.request("GET", "/flags/nav");
    (expect(m) as unknown as BivrothaMatchers<void>).toHaveCalled("GET /flags/{key}");
    (expect(m) as unknown as { not: BivrothaMatchers<void> }).not.toHaveCalled(
      "DELETE /flags/{key}",
    );
  });

  it("a failing match says what was sent", async () => {
    const t = createTestClient();
    await t.client.track("a", {});
    const r = await matchers.toHaveTracked(t, "b");
    expect(r.pass).toBe(false);
    expect(r.message()).toMatch(/sent: a/);
  });
});

describe("webhookDelivery", () => {
  const secret = "whsec_test";
  it("round-trips through constructEvent for every type", async () => {
    for (const type of Object.keys(SAMPLE_WEBHOOKS) as WebhookType[]) {
      const d = await webhookDelivery(type, undefined, { secret });
      const ev = await constructEvent(secret, d.body, d.headers);
      expect(ev.type, type).toBe(WEBHOOK_SUCCESSORS[type] ?? type);
      expect(ev.deliveryId, type).toBe(d.headers["x-bivrotha-delivery"] ?? null);
    }
  });

  it("takes your data, delivery id and time", async () => {
    const d = await webhookDelivery(
      "audience_entered",
      { ...SAMPLE_WEBHOOKS.audience_entered, subject: "u9" },
      { secret, deliveryId: "d1", at: new Date("2026-12-19T00:00:00Z") },
    );
    expect(d.headers["x-bivrotha-delivery"]).toBe("d1");
    expect(d.headers["x-bivrotha-signature"]).toMatch(/^t=1797638400,v1=/);
    const ev = await constructEvent(secret, d.body, d.headers, { now: 1797638400 });
    expect(ev).toMatchObject({ type: "audience_entered", deliveryId: "d1" });
    await expect(
      constructEvent("wrong", d.body, d.headers, { now: 1797638400 }),
    ).rejects.toMatchObject({
      code: "webhook_signature_invalid",
    });
  });
});

// The `testKit` section of the one conformance file (DX-40): the memory edge answers with the keys
// the live edge does. The public mirror copies it to testdata/conformance.json (overlay.py).
describe("test kit conformance", () => {
  const cases = (
    whole as unknown as {
      testKit: { cases: { name: string; route: string; method: string; keys: string[] }[] };
    }
  ).testKit.cases;
  for (const c of cases) {
    it(c.name, async () => {
      const edge = memoryEdge();
      const tpl = (ROUTES as Record<string, string>)[c.route] ?? "";
      const ctl = new AbortController();
      const res = await edge.fetch(`https://e${tpl.replace(/\{\w+\}/g, "x")}`, {
        method: c.method,
        signal: ctl.signal,
        ...(c.method === "POST" ? { body: "{}" } : {}),
      });
      expect(res.ok).toBe(true);
      if (c.keys.length) {
        expect(Object.keys((await res.json()) as object)).toEqual(expect.arrayContaining(c.keys));
      } else {
        expect(res.headers.get("content-type")).toBe("text/event-stream");
        ctl.abort();
      }
    });
  }
});

describe("a tracking plan offline (EV-64)", () => {
  const plan = {
    $defs: {
      signup: {
        type: "object",
        required: ["plan"],
        properties: { plan: { type: "string", enum: ["free", "pro"] } },
      },
    },
  };

  it("throws a PlanViolationError at the call for an event the plan does not list, and sends nothing", async () => {
    const t = createTestClient({ plan, onViolation: "throw" });
    const err = await t.client
      .track("not_in_plan", {}, { accountId: "a" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanViolationError);
    expect((err as PlanViolationError).rule).toBe("unknown_event");
    expect((err as PlanViolationError).eventName).toBe("not_in_plan");
    await t.client.flush();
    expect(t.edge.requests).toEqual([]);
    expect(t.edge.events).toEqual([]);
  });

  it("names the field of an event that breaks its schema, and lets a good one through", async () => {
    const t = createTestClient({ plan });
    await expect(t.client.track("signup", { plan: "gold" }, { accountId: "a" })).rejects.toThrow(
      /\$\.plan \(type:enum\)/,
    );
    await t.client.track("signup", { plan: "pro" }, { accountId: "a" });
    await t.expectTracked("signup", { plan: "pro" });
    expectNoPlanViolations(t.edge);
  });

  it("records violations instead when asked, and expectNoPlanViolations then throws", async () => {
    const t = createTestClient({ plan, onViolation: "record" });
    await t.client.track("signup", {}, { accountId: "a" });
    await t.client.track("not_in_plan", {}, { accountId: "a" });
    await t.client.flush();
    expect(t.edge.violations.map((v) => [v.eventName, v.issues[0]?.rule])).toEqual([
      ["signup", "required"],
      ["not_in_plan", "unknown_event"],
    ]);
    expect(() => expectNoPlanViolations(t.edge)).toThrow(PlanViolationError);
  });

  it("holds batch, identify and traits to the plan and takes a saved file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    const file = join(dir, "plan.json");
    const traits = { type: "object", properties: { plan: { type: "string", enum: ["free"] } } };
    writeFileSync(file, JSON.stringify({ ...plan, "x-bv-traits": traits }));
    const t = createTestClient({ plan: file });
    await expect(t.client.batch([{ event: "nope", subject: { accountId: "a" } }])).rejects.toThrow(
      PlanViolationError,
    );
    await expect(t.client.identify({ accountId: "a", traits: { plan: "pro" } })).rejects.toThrow(
      /\$\.plan \(type:enum\)/,
    );
    await expect(t.client.traits({ accountId: "a" }, { plan: "pro" })).rejects.toThrow(
      PlanViolationError,
    );
  });
});
