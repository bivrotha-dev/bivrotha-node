import { afterEach, describe, expect, it, vi } from "vitest";
import { Bivrotha, BivrothaError, type ClientOptions } from "./index.js";

afterEach(() => vi.useRealTimers());

const errorBody = (status: number, error: string) =>
  new Response(JSON.stringify({ error, message: error, requestId: "req_1" }), { status });

function mk(f: typeof fetch, o: Partial<ClientOptions> = {}) {
  const errors: Array<{ err: unknown; op: string }> = [];
  const bv = new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    consent: ["analytics"],
    fetch: f,
    sleep: async () => {},
    remoteConfig: false,
    onError: (err, info) => errors.push({ err, op: info.op }),
    ...o,
  });
  return { bv, errors };
}

describe("recommend failure rule (RC-79)", () => {
  it("a 503 resolves an empty list with fallback unavailable, one request, never retried", async () => {
    const f = vi.fn<typeof fetch>(async () => errorBody(503, "recommend_unavailable"));
    const { bv, errors } = mk(f);
    const r = await bv.recommend({ subject: "u1" });
    expect(r).toMatchObject({
      items: [],
      fallback: "unavailable",
      personalized: false,
      error: { status: 503, code: "recommend_unavailable" },
    });
    expect(f).toHaveBeenCalledTimes(1);
    expect(errors.map((e) => e.op)).toEqual(["recommend"]);
  });

  it("a 429 on the shared GET resolves the same way", async () => {
    const f = vi.fn<typeof fetch>(async () => errorBody(429, "rate_limited"));
    const { bv } = mk(f);
    const r = await bv.recommend({ slot: "home" });
    expect(r.fallback).toBe("unavailable");
    expect(r.error?.status).toBe(429);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a network error resolves with status 0 and network_error", async () => {
    const f = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed");
    });
    const { bv } = mk(f);
    expect((await bv.recommend({ subject: "u1" })).error).toEqual({
      status: 0,
      code: "network_error",
    });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a fetch that never answers resolves after the timeout with code timeout", async () => {
    vi.useFakeTimers();
    const f = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
    const { bv } = mk(f);
    const p = bv.recommend({ subject: "u1", timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(101);
    const r = await p;
    expect(r.fallback).toBe("unavailable");
    expect(r.error).toEqual({ status: 0, code: "timeout" });
  });

  for (const [status, code] of [
    [400, "invalid_request"],
    [401, "unauthorized"],
    [403, "server_only"],
    [404, "unknown_slot"],
    [413, "too_large"],
    [421, "wrong_region"],
  ] as const) {
    it(`a ${status} throws`, async () => {
      const f = vi.fn<typeof fetch>(async () => errorBody(status, code));
      const { bv } = mk(f);
      const e = await bv.recommend({ subject: "u1" }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(BivrothaError);
      expect(e).toMatchObject({ status, code });
      expect(f).toHaveBeenCalledTimes(1);
    });
  }

  it("throwOnError restores throwing, per client and per call", async () => {
    const f = vi.fn<typeof fetch>(async () => errorBody(503, "recommend_unavailable"));
    await expect(mk(f, { throwOnError: true }).bv.recommend({ subject: "u1" })).rejects.toMatchObject(
      { status: 503 },
    );
    await expect(
      mk(f).bv.recommend({ subject: "u1", throwOnError: true }),
    ).rejects.toMatchObject({ status: 503 });
    const r = await mk(f, { throwOnError: true }).bv.recommend({
      subject: "u1",
      throwOnError: false,
    });
    expect(r.fallback).toBe("unavailable");
  });

  it("the request carries the timeout less 50 ms: 1000 by default, recommendTimeoutMs, then the call's", async () => {
    const f = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ items: [] })));
    const sent = () => JSON.parse(String(f.mock.calls.at(-1)?.[1]?.body));
    await mk(f).bv.recommend({ subject: "u1" });
    expect(sent().timeoutMs).toBe(950);
    await mk(f, { recommendTimeoutMs: 400 }).bv.recommend({ subject: "u1" });
    expect(sent().timeoutMs).toBe(350);
    await mk(f).bv.recommend({ subject: "u1", timeoutMs: 2000 });
    expect(sent().timeoutMs).toBe(1950);
    expect(sent()).not.toHaveProperty("throwOnError");
  });

  it("refuses a timeoutMs outside 20..60000 before any request", async () => {
    const f = vi.fn<typeof fetch>();
    await expect(mk(f).bv.recommend({ subject: "u1", timeoutMs: 10 })).rejects.toThrow(/timeoutMs/);
    await expect(mk(f).bv.recommend({ subject: "u1", timeoutMs: 60001 })).rejects.toThrow(
      /timeoutMs/,
    );
    expect(f).not.toHaveBeenCalled();
  });
});
