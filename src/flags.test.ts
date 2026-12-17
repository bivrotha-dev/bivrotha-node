import { describe, expect, it, vi } from "vitest";
import { bucket, evaluate, type Flag, FlagStore, sseData } from "./flags.js";
import { createTestClient } from "./testing.js";

const flag: Flag = {
  key: "checkout",
  enabled: true,
  default_variant: "control",
  variants: [
    { key: "control", weight: 50 },
    { key: "new", weight: 50, value: { color: "green" } },
  ],
  audience: null,
  rollout_pct: 100,
};

describe("evaluate", () => {
  it("is deterministic and in range", () => {
    const b = bucket("variant", "checkout", "u1");
    expect(b).toBe(bucket("variant", "checkout", "u1"));
    expect(b).toBeGreaterThanOrEqual(0);
    expect(b).toBeLessThan(1);
  });
  it("splits roughly by weight", () => {
    let n = 0;
    for (let i = 0; i < 2000; i++) if (evaluate(flag, `u${i}`, true).variant === "new") n++;
    expect(n).toBeGreaterThan(850);
    expect(n).toBeLessThan(1150);
  });
  it("falls back with a reason", () => {
    expect(evaluate(flag, "u", false).reason).toBe("no_consent");
    expect(evaluate(flag, undefined, true).reason).toBe("no_subject");
    expect(evaluate({ ...flag, enabled: false }, "u", true).reason).toBe("disabled");
    expect(evaluate({ ...flag, audience: "vip" }, "u", true).reason).toBe("audience");
    expect(evaluate({ ...flag, rollout_pct: 0 }, "u", true).reason).toBe("rollout");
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
        c.enqueue(enc.encode("event: flags\ndata: {\"a\":"));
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
