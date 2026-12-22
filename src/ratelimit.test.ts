import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { BivrothaError, parseRateLimit, RateLimitError } from "./errors.js";
import { Bivrotha } from "./index.js";

const limitHeaders = (remaining: number) => ({
  "ratelimit-limit": "400",
  "ratelimit-remaining": String(remaining),
  "ratelimit-reset": "2",
  "ratelimit-policy": '400;w=2;name="property"',
});

describe("rate limit state (OP-56, OP-57)", () => {
  it("rateLimit holds the headers of the last answer", async () => {
    const f: typeof fetch = async () =>
      new Response(JSON.stringify({ events: [], nextCursor: null }), {
        status: 200,
        headers: limitHeaders(399),
      });
    const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
    expect(bv.rateLimit).toBeUndefined();
    await bv.events.list({});
    expect(bv.rateLimit).toEqual({
      limit: 400,
      remaining: 399,
      resetSeconds: 2,
      scope: "property",
    });
  });

  it("a 429 is retried after the wait the edge named, not a shorter guess", async () => {
    const waits: number[] = [];
    const answers = [
      new Response(
        JSON.stringify({
          error: "rate_limited",
          scope: "ip",
          limit: 200,
          burst: 400,
          retryAfterMs: 750,
        }),
        { status: 429, headers: { ...limitHeaders(0), "retry-after": "1" } },
      ),
      new Response(JSON.stringify({ events: [], nextCursor: null }), { status: 200 }),
    ];
    const f: typeof fetch = async () => answers.shift() ?? new Response("{}", { status: 500 });
    const bv = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      fetch: f,
      remoteConfig: false,
      retry: { baseMs: 1, maxMs: 1 },
      sleep: async (ms: number) => {
        waits.push(ms);
      },
    });
    await bv.events.list({});
    expect(waits).toEqual([1000]); // Retry-After 1 s is the larger of the two
    expect(bv.rateLimit?.remaining).toBe(0);
  });

  it("uses retryAfterMs when Retry-After is shorter", async () => {
    const waits: number[] = [];
    const answers = [
      new Response(JSON.stringify({ error: "rate_limited", retryAfterMs: 2500 }), { status: 429 }),
      new Response(JSON.stringify({ events: [], nextCursor: null }), { status: 200 }),
    ];
    const f: typeof fetch = async () => answers.shift() ?? new Response("{}", { status: 500 });
    const bv = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      fetch: f,
      remoteConfig: false,
      retry: { baseMs: 1, maxMs: 1 },
      sleep: async (ms: number) => {
        waits.push(ms);
      },
    });
    await bv.events.list({});
    expect(waits).toEqual([2500]);
  });
});

interface RateLimitCase {
  name: string;
  headers?: Record<string, string>;
  error?: { status: number; headers: Record<string, string>; body: unknown };
  expect: Record<string, unknown> | null;
}

describe("shared conformance suite: rateLimit", () => {
  for (const c of (whole as unknown as { rateLimit: { cases: RateLimitCase[] } }).rateLimit.cases) {
    it(c.name, async () => {
      if (c.headers) {
        expect(parseRateLimit(new Headers(c.headers)) ?? null).toEqual(c.expect);
        return;
      }
      const e = c.error;
      if (!e) throw new Error("a case needs headers or error");
      const err = await BivrothaError.from(
        new Response(JSON.stringify(e.body), { status: e.status, headers: e.headers }),
      );
      expect(err).toBeInstanceOf(RateLimitError);
      expect(err).toMatchObject(c.expect as object);
    });
  }
});
