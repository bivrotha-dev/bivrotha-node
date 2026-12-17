import { describe, expect, it, vi } from "vitest";
import { bucket, evaluateWith, type Flag, LocalFlags, SSEParser } from "./flags.js";
import { Bivrotha } from "./index.js";

const flag: Flag = {
  key: "checkout",
  enabled: true,
  default_variant: "control",
  variants: [
    { key: "control", weight: 50 },
    { key: "b", weight: 50 },
  ],
};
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
    const t = transport(vi.fn<typeof fetch>().mockResolvedValue(json(doc([flag]))), false);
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
      transport(vi.fn<typeof fetch>().mockResolvedValue(json(doc([cfg])))),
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

  it("is reachable from the client and sends exposures through track", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async (url) =>
      String(url).endsWith("/v1/flags")
        ? json(doc([{ ...flag, variants: [{ key: "b", weight: 1 }], default_variant: "b" }]))
        : new Response("{}", { status: 202 }),
    );
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "bvk_x", propertyId: "p", fetch: f });
    expect(() => new Bivrotha({ baseUrl: "https://e", apiKey: "k" }).flags()).toThrow();
    const lf = c.flags({ mode: "manual" });
    await lf.ready();
    // Per-visitor consent from the call; the client itself has none.
    expect(lf.variant("checkout", { accountId: "u" })).toBe("b");
    expect(f.mock.calls.some(([u]) => String(u).endsWith("/v1/events"))).toBe(false);
    lf.variant("checkout", { accountId: "u2", consent: ["personalization", "analytics"] });
    await new Promise((r) => setTimeout(r, 0));
    const ev = f.mock.calls.find(([u]) => String(u).endsWith("/v1/events"));
    expect(JSON.parse(String(ev?.[1]?.body))).toMatchObject({
      eventName: "$exposure",
      attributes: { flag: "checkout", variant: "b" },
    });
  });
});
