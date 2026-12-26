import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";
import { parseQuota } from "./errors.js";
import { Bivrotha, BivrothaError, PlanLimitReachedError } from "./index.js";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("limits (OP-59, OP-62)", () => {
  it("a 402 plan_limit_reached is a PlanLimitReachedError with its numbers", async () => {
    const e = await BivrothaError.from(
      json(402, {
        error: "plan_limit_reached",
        message: "The Free plan allows 1 production properties; upgrade the plan to add more.",
        resource: "properties_prod",
        limit: 1,
        used: 1,
        plan: "free",
        upgradeUrl: "https://app.example.test/billing",
      }),
    );
    expect(e).toBeInstanceOf(PlanLimitReachedError);
    expect(e).toMatchObject({
      status: 402,
      code: "plan_limit_reached",
      resource: "properties_prod",
      limit: 1,
      used: 1,
      plan: "free",
      upgradeUrl: "https://app.example.test/billing",
    });
    expect(e.retryable).toBe(false);
  });

  it("a body without the numbers still raises the typed error", async () => {
    const e = await BivrothaError.from(json(402, { error: "plan_limit_reached" }));
    expect(e).toBeInstanceOf(PlanLimitReachedError);
    expect((e as PlanLimitReachedError).limit).toBeUndefined();
  });

  it("limits.get asks for the org, requestIncrease posts the org in the body", async () => {
    const seen: { method?: string; url: string; body?: unknown }[] = [];
    const f: typeof fetch = async (u, init) => {
      seen.push({
        ...(init?.method ? { method: init.method } : {}),
        url: String(u),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      return json(200, { ok: true });
    };
    const a = new Admin({ baseUrl: "https://app", token: "bvpat_t", orgId: "o1", fetch: f });
    await a.limits.get();
    await a.limits.requestIncrease({ scope: "mgmt", requested: 2000, reason: "batch job" });
    await a.limits.increaseRequests("o2");
    expect(seen[0]?.url).toBe("https://app/api/v1/limits?orgId=o1");
    expect(seen[1]).toMatchObject({
      method: "POST",
      body: { scope: "mgmt", requested: 2000, reason: "batch job", orgId: "o1" },
    });
    expect(seen[2]?.url).toBe("https://app/api/v1/limits/increase-requests?orgId=o2");
  });
});

// DX-89: the `edgeLimits` section of the shared conformance file (sdk/conformance.d/dx-p41.json).
interface Case {
  name: string;
  kind: "quota" | "pause" | "idempotencyKey";
  headers?: Record<string, string>;
  expect?: unknown;
  call?: { op: string; pairs?: number; events?: number };
  requests?: number;
  sleeps?: number[];
  path?: string;
}
const cases = (whole as unknown as { edgeLimits: { cases: Case[] } }).edgeLimits.cases;

const client = (f: typeof fetch, sleep: (ms: number) => Promise<void> = async () => {}) =>
  new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    consent: ["analytics", "personalization"],
    fetch: f,
    sleep,
    remoteConfig: false,
  });

describe("shared conformance suite: edgeLimits", () => {
  for (const c of cases.filter((x) => x.kind === "quota")) {
    it(c.name, async () => {
      expect(parseQuota(new Headers(c.headers))).toEqual(c.expect ?? undefined);
      const bv = client(
        async () =>
          new Response("{}", { status: 200, ...(c.headers ? { headers: c.headers } : {}) }),
      );
      expect(bv.limits.quota).toBeUndefined();
      await bv.whoami();
      expect(bv.limits.quota).toEqual(c.expect ?? undefined);
    });
  }

  for (const c of cases.filter((x) => x.kind === "pause")) {
    it(c.name, async () => {
      const seen: string[] = [];
      const sleeps: number[] = [];
      let n = 0;
      const f: typeof fetch = async (u) => {
        seen.push(new URL(String(u)).pathname);
        n++;
        const body = c.call?.op === "aliasBatch" ? { results: [], counts: {} } : {};
        // only the first answer carries the headers: the wait must not repeat on a header-less one
        return new Response(JSON.stringify(body), {
          status: 200,
          ...(n === 1 ? { headers: c.headers } : {}),
        });
      };
      const bv = client(f, async (ms) => void sleeps.push(ms));
      if (c.call?.op === "aliasBatch") {
        await bv.aliasBatch(
          Array.from({ length: c.call.pairs ?? 0 }, (_, i) => ({
            anonymousId: `a${i}`,
            accountId: `u${i}`,
          })),
        );
      } else {
        await bv.importEvents(
          Array.from({ length: c.call?.events ?? 0 }, (_, i) => ({
            event: "order_completed",
            occurredAt: "2026-01-01T00:00:00Z",
            subject: { accountId: `u${i}` },
            purpose: "analytics" as const,
          })),
        );
      }
      expect(seen.length).toBe(c.requests);
      expect(sleeps).toEqual(c.sleeps);
    });
  }

  for (const c of cases.filter((x) => x.kind === "idempotencyKey")) {
    it(c.name, async () => {
      const keys: (string | undefined)[] = [];
      const paths: string[] = [];
      const answers = [503, 200]; // one retry: the key stays the same
      const f: typeof fetch = async (u, init) => {
        paths.push(new URL(String(u)).pathname);
        keys.push((init?.headers as Record<string, string>)?.["idempotency-key"]);
        return new Response(JSON.stringify({ results: [], counts: {}, token: "t" }), {
          status: answers.shift() ?? 200,
        });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics", "personalization"],
        fetch: f,
        sleep: async () => {},
        retry: { baseMs: 1, maxMs: 1 },
        remoteConfig: false,
      });
      switch (c.call?.op) {
        case "alias":
          await bv.alias("anon", "u1");
          break;
        case "aliasBatch":
          await bv.aliasBatch([{ anonymousId: "anon", accountId: "u1" }]);
          break;
        case "visitorToken":
          await bv.visitorToken("anon");
          break;
        case "consentRevoke":
          await bv.consent.revoke("u1");
          break;
        default:
          await bv.importEvents([
            {
              event: "order_completed",
              occurredAt: "2026-01-01T00:00:00Z",
              subject: { accountId: "u1" },
              purpose: "analytics",
            },
          ]);
      }
      expect(paths).toEqual([c.path, c.path]);
      expect(keys[0]).toBeTruthy();
      expect(keys[1]).toBe(keys[0]);
    });
  }
});
