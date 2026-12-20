import { gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { Bivrotha, eventIdFrom } from "./index.js";

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 202 });
const body = (f: ReturnType<typeof vi.fn<typeof fetch>>, i = 0) =>
  JSON.parse(String(f.mock.calls[i]?.[1]?.body));

describe("group and import (EV-9, EV-11)", () => {
  it("group posts a group event with group_id and traits", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "bvk_k",
      propertyId: "p",
      consent: ["analytics"],
      fetch: f,
    });
    expect(await c.group("store-1", { name: "Acme", plan: "pro" }, { accountId: "u1" })).toBe(true);
    expect(f.mock.calls[0]?.[0]).toBe("https://e/v1/group");
    expect(body(f)).toMatchObject({
      eventName: "group",
      subject: { accountId: "u1" },
      attributes: { group_id: "store-1", name: "Acme", plan: "pro" },
    });
  });

  it("group is fail-closed without consent", async () => {
    const f = vi.fn<typeof fetch>();
    const c = new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "bvk_k",
      propertyId: "p",
      fetch: f,
    });
    expect(await c.group("g")).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it("importEvents keeps real ids and timestamps, chunks by 1000, sums results", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async (_u, init) => {
      const n = JSON.parse(String(init?.body)).events.length;
      return json({ accepted: n, quarantined: 0 });
    });
    const c = new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "bvk_k",
      propertyId: "p",
      consent: ["analytics"],
      compress: false,
      fetch: f,
    });
    const events = Array.from({ length: 1500 }, (_, i) => ({
      event: "purchase",
      occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
      props: { order_id: `o${i}`, revenue: { amount: "1.00", currency: "USD" } },
      ...(i === 0 ? { eventId: "0190f3f0-0000-7000-8000-000000000001" } : {}),
    }));
    events.push({ event: "x", occurredAt: new Date(), props: {}, purpose: "advertising" } as never);
    const r = await c.importEvents(events);
    expect(r).toEqual({
      accepted: 1500,
      quarantined: 0,
      duplicate: 0,
      test: 0,
      rejected: 0,
      valid: 0,
      anonymous: 0,
      sampled: 0,
      overBudget: 0,
      skipped: 1,
      errors: [],
      replayed: false,
      payloadMismatches: 0,
    });
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[0]?.[0]).toBe("https://e/v1/import");
    const first = body(f).events[0];
    expect(first.eventId).toBe("0190f3f0-0000-7000-8000-000000000001");
    expect(first.occurredAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("importEvents adds up every counter of every chunk (EV-10)", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () =>
      json({
        accepted: 1,
        quarantined: 0,
        duplicate: 2,
        test: 0,
        rejected: 1,
        valid: 0,
        anonymous: 3,
        sampled: 0,
        overBudget: 0,
        dryRun: false,
        warnings: [],
        events: [],
        requestId: "r",
      }),
    );
    const c = new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "bvk_k",
      propertyId: "p",
      consent: ["analytics"],
      fetch: f,
    });
    const r = await c.importEvents([
      { event: "x", occurredAt: new Date(), subject: { accountId: "u" } },
    ]);
    expect(r).toMatchObject({ accepted: 1, duplicate: 2, rejected: 1, anonymous: 3, skipped: 0 });
  });
});

describe("event ids that dedupe (EV-15, EV-17, EV-18, EV-Q2)", () => {
  type Row = Parameters<Bivrotha["importEvents"]>[0][number];
  const first: Row = {
    event: "purchase",
    occurredAt: "2026-03-01T12:00:00Z",
    props: { b: 2, a: { y: 1, x: 2 } },
    subject: { accountId: "u1" },
  };
  const second: Row = { ...first, occurredAt: "2026-03-01T12:00:01Z", props: { a: 1 } };
  const rows = [first, second];
  const mk = (f: typeof fetch, o: Record<string, unknown> = {}) =>
    new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "bvk_k",
      propertyId: "p",
      consent: ["analytics"],
      fetch: f,
      ...o,
    });
  const ids = (f: ReturnType<typeof vi.fn<typeof fetch>>, i: number): string[] =>
    body(f, i).events.map((e: { eventId: string }) => e.eventId);

  it("importEvents derives the same ids for the same rows, whatever the key order", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 2 }));
    const c = mk(f);
    await c.importEvents(rows);
    await c.importEvents([{ ...first, props: { a: { x: 2, y: 1 }, b: 2 } }, second]);
    expect(ids(f, 0)).toEqual(ids(f, 1));
    expect(new Set(ids(f, 0)).size).toBe(2);
    expect(ids(f, 0)[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab]/);
  });

  it("importEvents keeps a given eventId", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const id = "0190f3f0-0000-7000-8000-000000000009";
    await mk(f).importEvents([{ ...first, eventId: id }]);
    expect(ids(f, 0)).toEqual([id]);
  });

  it("importEvents reports replayed and payloadMismatches", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        json({ accepted: 0, duplicate: 2, replayed: true, payloadMismatches: 1 }),
      )
      .mockImplementationOnce(async () => json({ accepted: 1, duplicate: 1, replayed: false }));
    const c = mk(f);
    expect(await c.importEvents(rows)).toMatchObject({
      duplicate: 2,
      replayed: true,
      payloadMismatches: 1,
    });
    expect(await c.importEvents(rows)).toMatchObject({ replayed: false, payloadMismatches: 0 });
    expect(await c.importEvents([])).toMatchObject({ replayed: false });
  });

  it("the dedupeKey send option travels in the envelope", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = mk(f, { flushAt: 1 });
    await c.track("purchase", {}, { accountId: "u" }, { dedupeKey: "order:o-1" });
    await c.track("purchase", {}, { accountId: "u" });
    await c.flush();
    expect(body(f, 0).dedupeKey).toBe("order:o-1");
    expect("dedupeKey" in body(f, 1)).toBe(false);
  });

  it("eventIdFrom is exported and deterministic", () => {
    expect(eventIdFrom("orders", "shop-1", "o-1")).toBe("d72073ef-d70a-5982-b204-85f530e3f834");
    expect(() => eventIdFrom("", "x")).toThrow(TypeError);
  });
});

describe("subject, purposes and atomic (EV-1, EV-5, EV-6)", () => {
  const mk = (f: typeof fetch, o: Record<string, unknown> = {}) =>
    new Bivrotha({
      baseUrl: "https://e",
      apiKey: "bvk_k",
      propertyId: "p",
      consent: ["analytics"],
      fetch: f,
      remoteConfig: false,
      ...o,
    });

  it("sends accountId alone when only the account is known", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = mk(f, { flushAt: 1 });
    await c.track("order_completed", {}, { accountId: "u_1" });
    await c.flush();
    expect(body(f).subject).toEqual({ accountId: "u_1" });
  });

  it("never puts the event id in the subject, and warns once when there is no id", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const warn = vi.fn();
    const c = mk(f, { flushAt: 1, logger: { warn } });
    await c.track("a", {});
    await c.track("b", {});
    await c.flush();
    expect(body(f).subject).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("no anonymousId and no accountId");
  });

  it('purpose "inherit" leaves purposes out and passes the consent gate', async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "bvk_k",
      propertyId: "p",
      fetch: f,
      flushAt: 1,
      remoteConfig: false,
    });
    expect(await c.track("x", {}, { accountId: "u" }, { purpose: "inherit" })).toBe(true);
    await c.flush();
    expect("purposes" in body(f)).toBe(false);
  });

  it("atomic is a query parameter of the explicit batch and import calls only", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = mk(f);
    const one = { event: "x", subject: { accountId: "u" } };
    await c.batch([one], { atomic: true });
    await c.batch([one]);
    await c.importEvents([{ ...one, occurredAt: new Date() }], { atomic: true });
    expect(f.mock.calls.map((x) => String(x[0]))).toEqual([
      "https://e/v1/batch?atomic=1",
      "https://e/v1/batch",
      "https://e/v1/import?atomic=1",
    ]);
  });
});

describe("effects and detection (MK-70, MK-71)", () => {
  const client = (f: ReturnType<typeof vi.fn<typeof fetch>>) =>
    new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "bvk_k",
      propertyId: "p",
      consent: ["analytics"],
      fetch: f,
    });

  it("importEvents sends ?effects= and per-event effects and detection", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 2 }));
    const c = client(f);
    const at = "2026-01-01T00:00:00Z";
    await c.importEvents([
      { event: "login", occurredAt: at },
      { event: "login", occurredAt: at, effects: "all", detection: { channel: "nightly_sync" } },
    ]);
    expect(f.mock.calls[0]?.[0]).toBe("https://e/v1/import");
    const [plain, own] = body(f).events;
    expect(plain.effects).toBeUndefined();
    expect(own).toMatchObject({ attributes: { detection: { channel: "nightly_sync" } } });
    expect(own.effects).toBeUndefined(); // all is the wire default
    await c.importEvents([{ event: "login", occurredAt: at, effects: "none" }], {
      effects: "all",
      atomic: true,
    });
    expect(f.mock.calls[1]?.[0]).toBe("https://e/v1/import?atomic=1&effects=all");
    expect(body(f, 1).events[0].effects).toBe("none");
  });

  it("track and batch carry effects", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = client(f);
    await c.batch([{ event: "login", options: { effects: "profile_only" } }]);
    expect(body(f).events[0].effects).toBe("profile_only");
  });
});

describe("actor (F-P10)", () => {
  const make = (extra: object = {}) => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "bvk_k",
      propertyId: "p",
      consent: ["analytics"],
      flushAt: 1,
      fetch: f,
      ...extra,
    });
    return { c, f };
  };

  it("an event carries no actor unless one is set", async () => {
    const { c, f } = make();
    await c.identify({ accountId: "u1" });
    expect(body(f).actor).toBeUndefined();
  });

  it("the client's actor is the default and a call's actor replaces it", async () => {
    const { c, f } = make({ actor: { kind: "automation", id: "rule_1" } });
    await c.identify({ accountId: "u1" });
    expect(body(f, 0).actor).toEqual({ kind: "automation", id: "rule_1" });
    await c.group(
      "g1",
      {},
      { accountId: "u1" },
      { actor: { kind: "agent", id: "agt_1", onBehalfOf: "u1" } },
    );
    expect(body(f, 1).actor).toEqual({ kind: "agent", id: "agt_1", onBehalfOf: "u1" });
  });

  it("an imported event takes its own actor", async () => {
    const { c, f } = make();
    await c.importEvents([
      { event: "purchase", occurredAt: "2026-01-01T00:00:00Z", actor: { kind: "system" } },
    ]);
    expect(body(f).events[0].actor).toEqual({ kind: "system" });
  });
});

describe("schemaVersion pinning (EV-56)", () => {
  const sent = async (opts: Partial<ConstructorParameters<typeof Bivrotha>[0]>, send?: object) => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "bvk_k",
      propertyId: "p",
      consent: ["analytics"],
      remoteConfig: false,
      flushAt: 1,
      fetch: f,
      ...opts,
    });
    await c.track("purchase", {}, { accountId: "u" }, send);
    await c.flush();
    return body(f);
  };
  it("leaves the field off by default", async () => {
    expect(await sent({})).not.toHaveProperty("schemaVersion");
  });
  it("pins from the per-event map and lets the call override it", async () => {
    expect(await sent({ schemaVersions: { purchase: 2 } })).toHaveProperty("schemaVersion", 2);
    expect(await sent({ schemaVersions: { purchase: 2 } }, { schemaVersion: 3 })).toHaveProperty(
      "schemaVersion",
      3,
    );
    expect(await sent({ schemaVersions: { other: 2 } })).not.toHaveProperty("schemaVersion");
  });
  it("treats 0 and non-integers as the latest", async () => {
    expect(await sent({}, { schemaVersion: 0 })).not.toHaveProperty("schemaVersion");
    expect(await sent({}, { schemaVersion: 1.5 })).not.toHaveProperty("schemaVersion");
  });
});

describe("seq (EV-26)", () => {
  const client = (f: ReturnType<typeof vi.fn<typeof fetch>>) =>
    new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "bvk_k",
      propertyId: "p",
      consent: ["analytics"],
      fetch: f,
    });

  it("traits and identify carry the sender's seq; nothing sets it by default", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = client(f);
    await c.traits({ accountId: "u1" }, { plan: "pro" }, { seq: 2 });
    await c.identify({ accountId: "u1", traits: { plan: "trial" } }, { seq: "9007199254740993" });
    await c.traits({ accountId: "u1" }, { plan: "free" });
    expect(body(f, 0).seq).toBe(2);
    expect(body(f, 1).seq).toBe("9007199254740993");
    expect(body(f, 2)).not.toHaveProperty("seq");
  });

  it("refuses a negative or fractional seq before sending", async () => {
    const f = vi.fn<typeof fetch>();
    const c = client(f);
    for (const seq of [-1, 1.5, "abc", "-3"])
      await expect(c.traits({ accountId: "u1" }, { a: 1 }, { seq })).rejects.toMatchObject({
        code: "invalid_event",
        fields: [{ path: "seq", rule: "min" }],
      });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("import receipts, dry run, importId and gzip (EV-95, EV-98)", () => {
  const at = "2026-01-01T00:00:00Z";
  const client = (f: ReturnType<typeof vi.fn<typeof fetch>>, extra: object = {}) =>
    new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f, ...extra });

  it("lists every row that was not accepted by its place in the array passed", async () => {
    const rejected = {
      index: 3,
      id: "id3",
      status: "rejected",
      reason: "schema_rejected",
      fields: [{ path: "events[3].attributes.revenue", rule: "money" }],
    };
    const answers = [
      {
        accepted: 998,
        rejected: 1,
        duplicate: 1,
        events: [rejected, { index: 4, status: "duplicate" }],
      },
      { quarantined: 1, events: [{ index: 0, status: "quarantined", reason: "policy:schema" }] },
    ];
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(answers.shift()));
    const c = client(f, { compress: false });
    // row 0 is dropped by the consent filter, so every later row sits one place further in `events`
    const events = [
      { event: "x", occurredAt: at, purpose: "advertising" as const },
      ...Array.from({ length: 1001 }, (_, i) => ({ event: "x", occurredAt: at, props: { n: i } })),
    ];
    const r = await c.importEvents(events);
    expect(r).toMatchObject({ skipped: 1, rejected: 1, duplicate: 1, quarantined: 1 });
    expect(r.errors).toEqual([
      { ...rejected, index: 4 },
      { index: 1001, status: "quarantined", reason: "policy:schema", fields: [] },
    ]);
  });

  it("dryRun and importId are query parameters; a dry run is marked", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => json({ valid: 1, events: [{ index: 0, status: "valid" }] }));
    const rows = [{ event: "x", occurredAt: at }];
    const r = await client(f).importEvents(rows, { dryRun: true, importId: "orders 2026" });
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/import?dryRun=1&importId=orders+2026");
    expect(r).toMatchObject({ dryRun: true, valid: 1, errors: [] });
    expect(await client(f).importEvents(rows)).not.toHaveProperty("dryRun");
  });

  it("gzips an import body over 64 KiB, or always with gzip: true, never with gzip: false", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = client(f);
    const small = [{ event: "x", occurredAt: at }];
    const big = Array.from({ length: 400 }, (_, i) => ({
      event: "x",
      occurredAt: at,
      props: { n: i, note: "z".repeat(200) },
    }));
    await c.importEvents(small);
    await c.importEvents(big);
    await c.importEvents(small, { gzip: true });
    await c.importEvents(big, { gzip: false });
    const enc = (i: number) =>
      (f.mock.calls[i]?.[1]?.headers as Record<string, string>)?.["content-encoding"];
    expect([enc(0), enc(1), enc(2), enc(3)]).toEqual([undefined, "gzip", "gzip", undefined]);
    const sent = f.mock.calls[2]?.[1]?.body as ArrayBuffer;
    expect(JSON.parse(gunzipSync(Buffer.from(sent)).toString()).events).toHaveLength(1);
    // the choice is never part of the body
    expect(String(f.mock.calls[3]?.[1]?.body)).not.toContain("gzip");
  });
});
