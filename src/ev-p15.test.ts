import { gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { Bivrotha, type ClientOptions, splitByBytes } from "./index.js";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const mk = (f: typeof fetch, o: Partial<ClientOptions> = {}) =>
  new Bivrotha({
    baseUrl: "https://e/",
    apiKey: "k",
    propertyId: "p1",
    consent: ["analytics"],
    fetch: f,
    sleep: async () => {},
    remoteConfig: false,
    onError: () => {},
    maxQueueSize: 5000,
    ...o,
  } as ClientOptions);
const LIMITS = {
  maxBatchEvents: 100,
  serverBatch: { maxEvents: 1000, maxBodyBytes: 5242880, maxInflatedBytes: 20971520 },
  credential: {
    type: "secret",
    scopes: ["ingest"],
    rate: [{ scope: "key", limit: 400, remaining: 399, resetSeconds: 1 }],
  },
};

describe("limits() (EV-39)", () => {
  it("reads GET /v1/limits with the client's own credential, once", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(LIMITS));
    const c = mk(f);
    const a = await c.limits();
    await c.limits();
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/limits");
    const h = (f.mock.calls[0]?.[1] as RequestInit)?.headers as Record<string, string>;
    expect(h["x-bivrotha-secret"]).toBe("k");
    expect(a.serverBatch?.maxEvents).toBe(1000);
    expect(a.credential?.rate[0]?.scope).toBe("key");
  });

  it("does not keep a failed read", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => json({ error: "bad_secret" }, 401))
      .mockImplementation(async () => json(LIMITS));
    const c = mk(f);
    await expect(c.limits()).rejects.toThrow();
    expect((await c.limits()).maxBatchEvents).toBe(100);
  });
});

describe("server batches (EV-42)", () => {
  it("flushAt above 100 sends up to serverBatch.maxEvents events, gzipped", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async (u) =>
        String(u).endsWith("/v1/limits") ? json(LIMITS) : json({ accepted: 1 }, 202),
      );
    const c = mk(f, { flushAt: 1000, flushIntervalMs: 3_600_000 });
    for (let i = 0; i < 1000; i++) await c.track("page_view", { n: i }, { accountId: `u${i}` });
    await c.flush();
    const batches = f.mock.calls.filter((x) => String(x[0]).endsWith("/v1/batch"));
    expect(batches).toHaveLength(1);
    const init = batches[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)["content-encoding"]).toBe("gzip");
    const sent = JSON.parse(gunzipSync(Buffer.from(init.body as ArrayBuffer)).toString());
    expect(sent.events).toHaveLength(1000);
  });

  it("keeps to 100 when the edge states no server batch", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async (u) =>
        String(u).endsWith("/v1/limits")
          ? json({ maxBatchEvents: 100 })
          : json({ accepted: 1 }, 202),
      );
    const c = mk(f, { flushAt: 1000, flushIntervalMs: 3_600_000 });
    for (let i = 0; i < 250; i++) await c.track("page_view", { n: i }, { accountId: `u${i}` });
    await c.flush();
    expect(f.mock.calls.filter((x) => String(x[0]).endsWith("/v1/batch"))).toHaveLength(3);
  });

  it("splitByBytes keeps every part under the limit and loses nothing", () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ i, pad: "x".repeat(100) }));
    const parts = splitByBytes(items, 1000);
    expect(parts.flat()).toEqual(items);
    for (const p of parts) {
      const size = new TextEncoder().encode(JSON.stringify({ events: p })).length;
      expect(size).toBeLessThanOrEqual(1000);
    }
    expect(splitByBytes([], 1000)).toEqual([]);
    expect(splitByBytes([{ pad: "x".repeat(2000) }], 1000)).toHaveLength(1);
  });
});

describe("flush pauses on an empty rate-limit bucket (EV-41)", () => {
  it("waits for the reset before the next batch", async () => {
    const slept: number[] = [];
    let n = 0;
    const f = vi.fn<typeof fetch>().mockImplementation(async () => {
      n++;
      return new Response("{}", {
        status: 202,
        headers: {
          "ratelimit-limit": "400",
          "ratelimit-remaining": n === 1 ? "0" : "399",
          "ratelimit-reset": "2",
        },
      });
    });
    const c = mk(f, { flushAt: 1, sleep: async (ms: number) => void slept.push(ms) });
    await c.track("a", {}, { accountId: "u1" });
    await c.flush();
    await c.track("b", {}, { accountId: "u1" });
    await c.flush();
    expect(slept).toContain(2000);
    expect(f.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
