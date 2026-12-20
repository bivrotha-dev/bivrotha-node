import { describe, expect, it } from "vitest";
import { BivrothaError, parseRateLimit, RateLimitError } from "./errors.js";

const res = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

describe("consent scope and erase cap errors (CS-33)", () => {
  it("403 insufficient_scope names the scope the key lacks", async () => {
    const e = await BivrothaError.from(
      res(403, {
        error: "insufficient_scope",
        message: "this key needs the erase scope",
        fields: [
          { path: "scopes", rule: "required:erase", message: "this key needs the erase scope" },
        ],
        requestId: "r1",
      }),
    );
    expect(e).toMatchObject({ status: 403, code: "insufficient_scope", requestId: "r1" });
    expect(e.message).toBe("this key needs the erase scope");
    expect(e.fields).toEqual([
      { path: "scopes", rule: "required:erase", message: "this key needs the erase scope" },
    ]);
    expect(e.retryable).toBe(false);
  });

  it("429 erase_rate_limited is not retried and carries Retry-After", async () => {
    const e = await BivrothaError.from(
      res(
        429,
        {
          error: "erase_rate_limited",
          message: "this key has reached its limit of 2 erasures per hour",
        },
        { "retry-after": "1800" },
      ),
    );
    expect(e).toMatchObject({ status: 429, code: "erase_rate_limited", retryAfter: 1800 });
    expect(e.retryable).toBe(false);
    // an ordinary 429 is still retried
    expect((await BivrothaError.from(res(429, { error: "rate_limited" }))).retryable).toBe(true);
  });
});

describe("rate limit errors (OP-56, OP-57)", () => {
  const headers = {
    "retry-after": "1",
    "ratelimit-limit": "400",
    "ratelimit-remaining": "0",
    "ratelimit-reset": "2",
    "ratelimit-policy": '400;w=2;name="property"',
  };

  it("a 429 rate_limited names the bucket and keeps the headers", async () => {
    const e = await BivrothaError.from(
      res(
        429,
        {
          error: "rate_limited",
          message: "rate limit for scope property (200/s, burst 400) reached; retry after 40 ms",
          scope: "property",
          limit: 200,
          burst: 400,
          retryAfterMs: 40,
        },
        headers,
      ),
    );
    expect(e).toBeInstanceOf(RateLimitError);
    expect(e).toMatchObject({
      status: 429,
      scope: "property",
      limit: 200,
      burst: 400,
      retryAfterMs: 40,
      retryAfter: 1,
      rateLimit: { limit: 400, remaining: 0, resetSeconds: 2, scope: "property" },
    });
    expect(e.retryable).toBe(true);
  });

  it("a 429 with scope group says one group is over its share, nothing else is", async () => {
    const e = await BivrothaError.from(
      res(429, { error: "rate_limited", scope: "group", limit: 400, burst: 800, retryAfterMs: 5 }),
    );
    expect(e).toBeInstanceOf(RateLimitError);
    expect((e as RateLimitError).scope).toBe("group");
    expect((e as RateLimitError).groupLimited).toBe(true);
    const o = await BivrothaError.from(res(429, { error: "rate_limited", scope: "org" }));
    expect((o as RateLimitError).groupLimited).toBe(false);
  });

  it("a 429 without the new fields is still a RateLimitError", async () => {
    const e = await BivrothaError.from(res(429, { error: "rate_limited" }));
    expect(e).toBeInstanceOf(RateLimitError);
    expect((e as RateLimitError).scope).toBeUndefined();
    expect((await BivrothaError.from(res(429, { error: "erase_rate_limited" }))).name).toBe(
      "BivrothaError",
    );
  });

  it("parses the four headers, and nothing when one is missing", () => {
    expect(parseRateLimit(new Headers(headers))).toEqual({
      limit: 400,
      remaining: 0,
      resetSeconds: 2,
      scope: "property",
    });
    expect(parseRateLimit(new Headers({ "ratelimit-limit": "400" }))).toBeUndefined();
    expect(parseRateLimit(new Headers())).toBeUndefined();
  });
});

describe("retryable and retryAfter come from the body (DX-81)", () => {
  it("a 503 whose body says retryable false is not retried", async () => {
    const e = await BivrothaError.from(
      res(503, { error: "profile_unavailable", message: "m", retryable: false }),
    );
    expect(e.retryable).toBe(false);
  });

  it("the body's retryAfter beats the header; without one the header serves", async () => {
    const both = await BivrothaError.from(
      res(429, { error: "rate_limited", retryable: true, retryAfter: 5 }, { "retry-after": "9" }),
    );
    expect(both.retryAfter).toBe(5);
    const header = await BivrothaError.from(
      res(429, { error: "rate_limited" }, { "retry-after": "9" }),
    );
    expect(header.retryAfter).toBe(9);
  });

  it("erase_rate_limited is never retried, whatever an older body says", async () => {
    const e = await BivrothaError.from(
      res(429, { error: "erase_rate_limited", retryable: true, retryAfter: 1800 }),
    );
    expect(e).toMatchObject({ retryAfter: 1800 });
    expect(e.retryable).toBe(false);
  });

  it("the plan error keeps its own fields next to the new ones", async () => {
    const e = await BivrothaError.from(
      res(402, {
        error: "plan_upgrade_required",
        requiredPlan: "growth",
        feature: "sso",
        retryable: false,
      }),
    );
    expect(e).toMatchObject({ requiredPlan: "growth", feature: "sso" });
    expect(e.retryable).toBe(false);
  });
});
