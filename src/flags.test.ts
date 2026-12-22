import { describe, expect, it, vi } from "vitest";
import conformance from "../testdata/conformance.json" with { type: "json" };
import vectors from "../testdata/flags-v2-vectors.json" with { type: "json" };
import {
  bucket,
  type Decision,
  type EvalContext,
  evaluate,
  evaluateWith,
  type Flag,
  FlagStore,
  LocalFlags,
  SSEParser,
  sseData,
} from "./flags.js";
import { createTestClient } from "./testing.js";

const flag: Flag = {
  key: "checkout",
  enabled: true,
  default_variant: "control",
  variants: [
    { key: "control", weight: 50 },
    { key: "b", weight: 50 },
  ],
};
// the shared vectors predate `rule_id` (AJ-71); they pin variant, value and exposure
const withoutRule = ({ rule_id: _r, ...d }: Decision): Decision => d;
const doc = (flags: Flag[]) => ({ version: 2, environment: "prod", flags });
const json = (b: unknown, etag = '"e1"') =>
  new Response(JSON.stringify(b), { status: 200, headers: { etag } });

describe("evaluator parity", () => {
  it("matches the engine hash and the shared v2 vectors", () => {
    expect(bucket("variant", "checkout", "u1").toFixed(12)).toBe("0.224690276589");
    const f: Flag = {
      ...flag,
      rollout_pct: 0,
      rules: [
        { conditions: [{ attr: "trait.plan", op: "eq", value: "pro" }], variant: "b" },
        { conditions: [{ attr: "trait.age", op: "gte", value: 18 }], rollout_pct: 100 },
      ],
    };
    const ctx = { subject: "u1", personalization: true };
    expect(evaluateWith(f, { ...ctx, traits: { plan: "pro" } })).toEqual({
      variant: "b",
      value: "b",
      exposure: false,
      rule_id: "rule_0",
    });
    expect(evaluateWith(f, { ...ctx, traits: { age: 18 } }).exposure).toBe(true);
    expect(evaluateWith(f, ctx).exposure).toBe(false);
  });
});

describe("SSEParser", () => {
  it("handles split chunks, comments, CRLF and multi-line data", () => {
    const p = new SSEParser();
    expect(p.push("retry: 5000\n\n: ping\n\nevent: fla")).toEqual([]);
    expect(p.push('gs\r\nid: "e2"\r\ndata: {"a":\ndata: 1}\r\n\r\n')).toEqual([
      { event: "flags", id: '"e2"', data: '{"a":\n1}' },
    ]);
  });
});

describe("LocalFlags", () => {
  const transport = (f: typeof fetch, consent = true) => ({
    baseUrl: "https://e",
    headers: { "x-bivrotha-property": "p", "x-bivrotha-secret": "s" },
    fetch: f,
    sleep: async () => {},
    consented: () => consent,
    exposure: vi.fn(async () => true),
  });

  it("evaluates locally after one fetch, revalidates with the ETag and dedupes exposures", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(doc([flag])))
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    const t = transport(f);
    const lf = new LocalFlags(t, { mode: "manual" });
    await lf.ready();
    const v = lf.variant("checkout", { accountId: "acct-1" });
    for (let i = 0; i < 100; i++) expect(lf.variant("checkout", { accountId: "acct-1" })).toBe(v);
    expect(f).toHaveBeenCalledTimes(1);
    expect(t.exposure).toHaveBeenCalledTimes(1);
    // Sticky across devices: bucketed by the account id, not the device's anonymous id.
    expect(lf.variant("checkout", { accountId: "acct-1", anonymousId: "other-device" })).toBe(v);
    expect(lf.variant("missing", { accountId: "acct-1" }, "fb")).toBe("fb");
    await lf.refresh();
    const h = f.mock.calls[1]?.[1]?.headers as Record<string, string>;
    expect(h["if-none-match"]).toBe('"e1"');
    expect(h["x-bivrotha-secret"]).toBe("s");
    expect(lf.flags()).toHaveLength(1);
  });

  it("serves defaults without consent and never records an exposure", async () => {
    const t = transport(
      vi.fn<typeof fetch>().mockImplementation(async () => json(doc([flag]))),
      false,
    );
    const lf = new LocalFlags(t, { mode: "manual" });
    await lf.ready();
    expect(lf.evaluate("checkout", { accountId: "a" })).toEqual({
      variant: "control",
      value: "control",
      exposure: false,
    });
    expect(t.exposure).not.toHaveBeenCalled();
  });

  it("returns typed values with a type-checked fallback", async () => {
    const cfg: Flag = {
      key: "limits",
      enabled: true,
      default_variant: "base",
      type: "json",
      variants: [
        { key: "base", weight: 0, value: { max: 10 } },
        { key: "big", weight: 1, value: { max: 50 } },
      ],
    };
    const lf = new LocalFlags(
      transport(vi.fn<typeof fetch>().mockImplementation(async () => json(doc([cfg])))),
      { mode: "manual" },
    );
    await lf.ready();
    expect(lf.value("limits", { max: 1 }, { anonymousId: "x" })).toEqual({ max: 50 });
    expect(lf.value("limits", 5, { anonymousId: "x" })).toBe(5);
    expect(lf.all({ anonymousId: "x" }).limits?.variant).toBe("big");
  });

  it("applies documents pushed over the stream", async () => {
    const enc = new TextEncoder();
    const off = { ...flag, enabled: false };
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(`event: flags\nid: "e2"\ndata: ${JSON.stringify(doc([off]))}\n\n`));
        c.close();
      },
    });
    let lf: LocalFlags | undefined;
    const changed = new Promise<Flag[]>((resolve) => {
      const f = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(json(doc([flag])))
        .mockResolvedValueOnce(new Response(body, { status: 200 }))
        .mockImplementation(async () => {
          lf?.close();
          throw new Error("closed");
        });
      let n = 0;
      lf = new LocalFlags(transport(f), {
        onChange: (fl) => {
          if (++n === 2) resolve(fl);
        },
      });
    });
    expect((await changed)[0]?.enabled).toBe(false);
    lf?.close();
  });

  it("serves a necessary flag without consent, but records no exposure without analytics (AJ-67)", async () => {
    const nec: Flag = { ...flag, key: "release", purpose: "necessary" };
    const mk = (consented: (p: string) => boolean) => {
      const t = {
        ...transport(vi.fn<typeof fetch>().mockImplementation(async () => json(doc([nec, flag])))),
        consented,
      };
      return { t, lf: new LocalFlags(t, { mode: "manual" }) };
    };
    const none = mk(() => false);
    await none.lf.ready();
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++)
      seen.add(none.lf.variant("release", { anonymousId: `${i}a`, consent: [] }));
    expect([...seen].sort()).toEqual(["b", "control"]);
    expect(none.t.exposure).not.toHaveBeenCalled();
    // a personalization flag stays closed
    expect(none.lf.variant("checkout", { anonymousId: "a1" })).toBe("control");
    // with analytics (but still no personalization) the exposure is recorded
    const analytics = mk((p) => p === "analytics");
    await analytics.lf.ready();
    for (let i = 0; i < 40; i++) analytics.lf.variant("release", { anonymousId: `${i}a` });
    expect(analytics.t.exposure.mock.calls.length).toBeGreaterThan(10);
    // an explicit bucketId decides the bucket, whatever the ids are
    const v = analytics.lf.variant("release", { anonymousId: "x", bucketId: "same" });
    expect(analytics.lf.variant("release", { accountId: "y", bucketId: "same" })).toBe(v);
  });

  it("keeps a first_seen_id variant across signup and learns the first id from the lookup (AJ-68)", async () => {
    const fsi: Flag = { ...flag, key: "fsi", bucket_by: "first_seen_id" };
    const f = vi.fn<typeof fetch>().mockImplementation(async (u) => {
      if (String(u).includes("subject="))
        return json({
          ...doc([fsi]),
          bucketId: "anon-1",
          segments: [],
          traits: {},
          preferences: {},
        });
      return json(doc([fsi]));
    });
    const lf = new LocalFlags(transport(f), { mode: "manual" });
    await lf.ready();
    const before = lf.variant("fsi", { anonymousId: "anon-1", firstSeenId: "anon-1" });
    const after = lf.variant("fsi", { accountId: "acct-9", firstSeenId: "anon-1" });
    expect(after).toBe(before);
    const user = await lf.resolve({ accountId: "acct-9" });
    expect(user.firstSeenId).toBe("anon-1");
    expect(lf.variant("fsi", user)).toBe(before);
  });

  it("looks a person up once per ttl, merges what the caller passed and bounds the cache (AJ-69)", async () => {
    const vip: Flag = {
      ...flag,
      key: "vip_banner",
      rollout_pct: 0,
      rules: [
        { conditions: [{ attr: "audience", op: "in", value: ["seg-1"] }], variant: "b" },
        { conditions: [{ attr: "preference.tier", op: "eq", value: "gold" }], variant: "b" },
      ],
    };
    const f = vi.fn<typeof fetch>().mockImplementation(async (u) => {
      const who = new URL(String(u)).searchParams.get("subject");
      return json({
        ...doc([vip]),
        subject: who,
        segments: who === "u_1" ? ["seg-1"] : [],
        traits: { plan: "pro" },
        preferences: { tier: "gold" },
      });
    });
    const now = vi.spyOn(Date, "now");
    let t = 1_000_000;
    now.mockImplementation(() => t);
    const lf = new LocalFlags(transport(f), {
      mode: "manual",
      lookup: { ttlMs: 60_000, maxEntries: 2 },
    });
    await lf.ready();
    expect(lf.variant("vip_banner", { accountId: "u_1" })).toBe("control"); // not looked up yet
    const u = await lf.resolve({ accountId: "u_1", traits: { plan: "team" } });
    expect(u).toMatchObject({ segments: ["seg-1"], traits: { plan: "team" } }); // the caller wins
    expect(lf.variant("vip_banner", u)).toBe("b");
    const calls = () => f.mock.calls.filter(([x]) => String(x).includes("subject=")).length;
    expect(calls()).toBe(1);
    expect(f.mock.calls[1]?.[0]).toBe("https://e/v1/flags?subject=u_1");
    await lf.resolve({ accountId: "u_1" });
    t += 59_000;
    await lf.resolve({ accountId: "u_1" });
    expect(calls()).toBe(1); // within the ttl: no request
    t += 2_000;
    await lf.resolve({ accountId: "u_1" });
    expect(calls()).toBe(2); // expired
    // at most maxEntries people are kept: u_1 is dropped once two newer ones arrived
    await lf.resolve({ accountId: "u_2" });
    await lf.resolve({ accountId: "u_3" });
    expect(calls()).toBe(4);
    await lf.resolve({ accountId: "u_1" });
    expect(calls()).toBe(5);
    await lf.resolve({ accountId: "u_3" });
    expect(calls()).toBe(5);
    // without the personalization purpose, or without an id, nothing is asked
    const none = new LocalFlags(transport(f, false), { mode: "manual" });
    await none.ready();
    expect(await none.resolve({ accountId: "u_9" })).toEqual({ accountId: "u_9" });
    expect(await lf.resolve({})).toEqual({});
    expect(calls()).toBe(5);
    now.mockRestore();
  });

  it("returns the user unchanged and reports when the lookup fails (AJ-69)", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(doc([flag])))
      .mockResolvedValueOnce(new Response("no", { status: 503 }));
    const onError = vi.fn();
    const lf = new LocalFlags(transport(f), { mode: "manual", onError });
    await lf.ready();
    const user = { accountId: "u_1" };
    expect(await lf.resolve(user)).toBe(user);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("splits roughly by weight", () => {
    let n = 0;
    for (let i = 0; i < 2000; i++) if (evaluate(flag, `u${i}`, true).variant === "b") n++;
    expect(n).toBeGreaterThan(850);
    expect(n).toBeLessThan(1150);
  });
  it("carries the variant value", () => {
    const d = evaluate({ ...flag, variants: [{ key: "new", weight: 1, value: 3 }] }, "u", true);
    expect(d).toMatchObject({ variant: "new", value: 3, exposure: true });
  });
});

describe("sseData", () => {
  it("joins data lines per event across chunks", async () => {
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode('event: flags\ndata: {"a":'));
        c.enqueue(enc.encode("1}\n\n: ping\n\ndata: x\r\ndata: y\n\n"));
        c.close();
      },
    });
    const out: string[] = [];
    for await (const d of sseData(body)) out.push(d);
    expect(out).toEqual(['{"a":1}', "x\ny"]);
  });
});

describe("FlagStore", () => {
  it("loads once and applies streamed updates", async () => {
    const load = vi.fn(async () => ({ flags: [flag] }));
    let push!: (s: string) => void;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        push = (s) => c.enqueue(new TextEncoder().encode(s));
      },
    });
    const s = new FlagStore({ load, stream: async () => new Response(body) });
    expect(Object.keys(await s.get())).toEqual(["checkout"]);
    await s.get();
    expect(load).toHaveBeenCalledTimes(1);
    push(`data: ${JSON.stringify({ flags: [{ ...flag, key: "other" }] })}\n\n`);
    await vi.waitFor(async () => expect(Object.keys(await s.get())).toEqual(["other"]));
    s.close();
  });
});

describe("client flags: purpose and bucket id", () => {
  it("serves necessary flags without the personalization purpose and nothing else", async () => {
    const t = createTestClient({ flags: { pollMs: 0 } });
    t.edge.flags = [
      { ...flag, key: "release", purpose: "necessary", variants: [{ key: "new", weight: 1 }] },
      { ...flag, variants: [{ key: "new", weight: 1 }] },
    ];
    const bare = t.client.withConsent(["analytics"]);
    expect(await bare.flag("release", undefined, { bucketId: "id1" })).toBe("new");
    expect(await bare.flag("checkout", "u1")).toBe("control");
    expect(await bare.flags("u1")).toEqual({ release: "new" });
    const d = await bare.flagDecision("release", undefined);
    expect(d).toMatchObject({ variant: "control", reason: "default" }); // no id: a split needs one
    // flags(subject) reads without exposures; flagExposed records u1's as it is shown (AJ-71)
    expect(await t.tracked("$exposure")).toHaveLength(1); // id1
    expect(await bare.flagExposed("release", "u1")).toBe(true);
    expect(await t.tracked("$exposure")).toHaveLength(2); // id1 and u1
    // without analytics either: served, but no exposure
    expect(await t.client.withConsent([]).flag("release", "u2")).toBe("new");
    expect(await t.tracked("$exposure")).toHaveLength(2);
    await t.client.shutdown();
  });
});

describe("exposure rules (AJ-71)", () => {
  it("all() queues nothing, exposed() queues one with the rule id, a second call none", async () => {
    const t = createTestClient({ flags: { pollMs: 0 } });
    t.edge.flags = [{ ...flag, key: "checkout_v2", variants: [{ key: "new", weight: 1 }] }];
    expect(await t.client.flags("u1")).toEqual({ checkout_v2: "new" });
    expect(await t.client.flag("checkout_v2", "u1", { exposure: false })).toBe("new");
    expect(await t.client.flagValue("checkout_v2", "u1", "x", { exposure: false })).toBe("new");
    await t.client.flush();
    expect(await t.tracked("$exposure")).toHaveLength(0);
    expect(await t.client.flagExposed("checkout_v2", "u1")).toBe(true);
    expect(await t.client.flagExposed("checkout_v2", "u1")).toBe(false);
    expect(await t.client.flagExposed("missing", "u1")).toBe(false);
    await t.client.flush();
    const sent = await t.tracked("$exposure");
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0])).toContain('"rule_id":"fallthrough"');
    // flags(user, { exposure: true }) keeps the old behaviour for callers that rely on it
    expect(await t.client.flags("u2", { exposure: true })).toEqual({ checkout_v2: "new" });
    expect(await t.tracked("$exposure")).toHaveLength(2);
    await t.client.shutdown();
  });

  it("LocalFlags: all() queues nothing, exposed() sends once, per-call exposure:false", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(doc([flag])));
    const t = {
      baseUrl: "https://e",
      headers: {},
      fetch: f,
      sleep: async () => {},
      consented: () => true,
      exposure: vi.fn(async () => true),
    };
    const lf = new LocalFlags(t, { mode: "manual" });
    await lf.ready();
    const user = { accountId: "acct-1" };
    const v = lf.all(user).checkout?.variant;
    lf.variant("checkout", user, "control", { exposure: false });
    lf.value("checkout", "x", user, { exposure: false });
    expect(t.exposure).not.toHaveBeenCalled();
    expect(lf.exposed("checkout", user)).toBe(true);
    expect(lf.exposed("checkout", user)).toBe(false);
    expect(lf.exposed("missing", user)).toBe(false);
    expect(t.exposure).toHaveBeenCalledTimes(1);
    expect(t.exposure).toHaveBeenCalledWith("checkout", v, user, { rule_id: "fallthrough" });
    // all(user, { exposure: true }) sends them all now, still once
    lf.all(user, { exposure: true });
    expect(t.exposure).toHaveBeenCalledTimes(1);
  });
});

describe("client flags", () => {
  it("evaluates locally, fails closed without personalization, logs one exposure", async () => {
    const t = createTestClient({ flags: { pollMs: 0 } });
    t.edge.flags = [{ ...flag, variants: [{ key: "new", weight: 1 }] }];
    expect(await t.client.flag("checkout", "u1")).toBe("new");
    expect(await t.client.flag("checkout", "u1")).toBe("new");
    expect(await t.client.flags("u1")).toEqual({ checkout: "new" });
    expect(t.edge.requests.filter((r) => r.path === "/v1/flags")).toHaveLength(1);
    expect(await t.tracked("$exposure")).toHaveLength(1);
    expect(await t.client.withConsent(["analytics"]).flag("checkout", "u1")).toBe("control");
    expect(await t.client.flag("missing", "u1", { fallback: "off" })).toBe("off");
    await t.client.shutdown();
  });
});

describe("client flagSync / flagsReady / flagsDocument (DX-Q3)", () => {
  it("returns the fallback before ready, then equals await flag() for 1000 subjects with no request", async () => {
    const t = createTestClient({ flags: { pollMs: 0 } });
    t.edge.flags = [flag];
    expect(t.client.flagSync("checkout", "u_1")).toBe("control");
    expect(t.client.flagSync("checkout", "u_1", { fallback: "off" })).toBe("off");
    await t.client.flagsReady();
    const before = t.edge.requests.filter((r) => r.path === "/v1/flags").length;
    for (let i = 0; i < 1000; i++) {
      const sub = `u_${i}`;
      expect(t.client.flagSync("checkout", sub)).toBe(await t.client.flag("checkout", sub));
    }
    expect(t.edge.requests.filter((r) => r.path === "/v1/flags")).toHaveLength(before);
    expect(t.client.flagSync("missing", "u_1", { fallback: "off" })).toBe("off");
    await t.client.shutdown();
  });

  it("fails closed without the personalization purpose and queues one exposure", async () => {
    const t = createTestClient({ flags: { pollMs: 0 } });
    t.edge.flags = [{ ...flag, variants: [{ key: "new", weight: 1 }] }];
    await t.client.flagsReady();
    expect(t.client.withConsent(["analytics"]).flagSync("checkout", "u1")).toBe("control");
    expect(t.client.flagSync("checkout", "u1")).toBe("new");
    expect(t.client.flagSync("checkout", "u1")).toBe("new");
    expect(await t.tracked("$exposure")).toHaveLength(1);
    await t.client.shutdown();
  });

  it("a per-call consent applies to flag, flagSync and flags", async () => {
    const t = createTestClient({ flags: { pollMs: 0 }, consent: [] });
    t.edge.flags = [{ ...flag, variants: [{ key: "new", weight: 1 }] }];
    expect(await t.client.flag("checkout", "u1")).toBe("control");
    const c = { consent: ["analytics", "personalization"] } as const;
    expect(await t.client.flag("checkout", "u1", c)).toBe("new");
    expect(t.client.flagSync("checkout", "u1", c)).toBe("new");
    expect(await t.client.flags("u1", c)).toEqual({ checkout: "new" });
    await t.client.shutdown();
  });

  it("flagsDocument returns the held rule set", async () => {
    const t = createTestClient({ flags: { pollMs: 0 } });
    t.edge.flags = [flag];
    expect((await t.client.flagsDocument()).flags.map((f) => f.key)).toEqual(["checkout"]);
    await t.client.shutdown();
  });
});

describe("shared conformance: flagSync", () => {
  type Case = {
    name: string;
    flags: Flag[];
    consent: ("analytics" | "personalization")[];
    subject: string;
    flag: string;
    fallback?: string;
    ready: boolean;
    reads?: number;
    expect: { variant: string; exposures: number };
  };
  const cases = (conformance as unknown as { flagSync: { cases: Case[] } }).flagSync.cases;
  it.each(cases)("$name", async (c) => {
    const t = createTestClient({ flags: { pollMs: 0 }, consent: c.consent });
    t.edge.flags = c.flags;
    if (c.ready) await t.client.flagsReady();
    let got = "";
    for (let i = 0; i < (c.reads ?? 1); i++)
      got = t.client.flagSync(c.flag, c.subject, c.fallback ? { fallback: c.fallback } : {});
    expect(got).toBe(c.expect.variant);
    expect(await t.tracked("$exposure")).toHaveLength(c.expect.exposures);
    await t.client.shutdown();
  });
});

describe("shared v2 vectors (sdk/flags-v2-vectors.json)", () => {
  const v = vectors as unknown as {
    bucket: { salt: string; flag: string; subject: string; value: string }[];
    flags: Flag[];
    cases: { name: string; flag: string; ctx: EvalContext; expect: Decision }[];
  };
  it.each(v.bucket)("bucket($salt, $flag, $subject)", (b) => {
    expect(bucket(b.salt, b.flag, b.subject).toFixed(12)).toBe(b.value);
  });
  it.each(v.cases)("$name", (c) => {
    const f = v.flags.find((x) => x.key === c.flag) as Flag;
    expect(withoutRule(evaluateWith(f, c.ctx))).toEqual(c.expect);
  });
  // v3: purpose, bucket_by with bucket_id, preference.<key>
  const v3 = (vectors as unknown as { v3: { flags: Flag[]; cases: typeof v.cases } }).v3;
  it.each(v3.cases)("v3: $name", (c) => {
    const f = v3.flags.find((x) => x.key === c.flag) as Flag;
    expect(withoutRule(evaluateWith(f, c.ctx))).toEqual(c.expect);
  });
});
