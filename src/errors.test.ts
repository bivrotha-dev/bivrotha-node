import { describe, expect, it } from "vitest";
import { BivrothaError } from "./errors.js";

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
