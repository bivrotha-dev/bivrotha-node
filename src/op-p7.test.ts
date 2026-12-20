// OP-45, OP-46: 429 quota_exceeded is not retried and carries what, how much and until when; a receipt
// with status held is a 202 and is not retried.
import { describe, expect, it, vi } from "vitest";
import fragment from "../testdata/conformance.d/op-p7.json" with { type: "json" };
import { QuotaExceededError } from "./errors.js";
import { Bivrotha, BivrothaError } from "./index.js";

const quotaBody = {
  error: "quota_exceeded",
  message: "the plan's monthly quota for accepted_events is used up (100000 of 100000)",
  meter: "accepted_events",
  scope: "plan",
  limit: 100000,
  used: 100000,
  resetsAt: "2027-01-01T00:00:00Z",
  upgradeUrl: "https://app.example/billing?orgId=o1",
  retryable: false,
  retryAfter: 1080000,
  requestId: "r1",
};

const client = (f: typeof fetch, waits: number[] = []) =>
  new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    fetch: f,
    remoteConfig: false,
    retry: { baseMs: 1, maxMs: 1 },
    sleep: async (ms: number) => void waits.push(ms),
  });

describe("429 quota_exceeded (OP-45)", () => {
  it("exposes meter, scope, limit, used, resetsAt and upgradeUrl, and is not retryable", async () => {
    const e = await BivrothaError.from(
      new Response(JSON.stringify(quotaBody), {
        status: 429,
        headers: { "retry-after": "1080000" },
      }),
    );
    expect(e).toBeInstanceOf(QuotaExceededError);
    expect(e).toMatchObject({
      status: 429,
      code: "quota_exceeded",
      meter: "accepted_events",
      scope: "plan",
      limit: 100000,
      used: 100000,
      resetsAt: "2027-01-01T00:00:00Z",
      upgradeUrl: "https://app.example/billing?orgId=o1",
      retryable: false,
      retryAfter: 1080000,
    });
  });

  it("is not retryable even from an older server whose body says nothing about it", async () => {
    const e = await BivrothaError.from(
      new Response(JSON.stringify({ error: "quota_exceeded", message: "quota" }), { status: 429 }),
    );
    expect(e.retryable).toBe(false);
  });

  it("is thrown after exactly one request; a rate_limited 429 is retried", async () => {
    let calls = 0;
    const quota: typeof fetch = async () => {
      calls++;
      return new Response(JSON.stringify(quotaBody), { status: 429 });
    };
    const waits: number[] = [];
    await expect(client(quota, waits).events.list({})).rejects.toMatchObject({
      code: "quota_exceeded",
      retryable: false,
    });
    expect(calls).toBe(1);
    expect(waits).toEqual([]);

    const answers = [
      new Response(JSON.stringify({ error: "rate_limited", retryable: true, retryAfter: 1 }), {
        status: 429,
      }),
      new Response(JSON.stringify({ events: [], nextCursor: null }), { status: 200 }),
    ];
    calls = 0;
    const limited: typeof fetch = async () => {
      calls++;
      return answers.shift() ?? new Response("{}", { status: 500 });
    };
    await client(limited).events.list({});
    expect(calls).toBe(2);
  });
});

// The server cases of the `quotaStop` section of sdk/conformance.d/op-p7.json

type Answer = { status: number; headers?: Record<string, string>; body?: unknown };
type QuotaCase = {
  name: string;
  scopes: string[];
  responses: Answer[];
  steps: { do: string; name?: string }[];
  expect: { requests: number; errors?: Record<string, unknown>[] };
};
const quotaCases = (
  fragment as unknown as { quotaStop: { cases: QuotaCase[] } }
).quotaStop.cases.filter((c) => c.scopes.includes("server"));

describe("shared conformance suite: quotaStop (OP-45, OP-46)", () => {
  for (const c of quotaCases)
    it(c.name, async () => {
      const answers = [...c.responses];
      const f = vi.fn<typeof fetch>(async () => {
        const a = answers.shift();
        return a
          ? new Response(JSON.stringify(a.body ?? null), {
              status: a.status,
              ...(a.headers ? { headers: a.headers } : {}),
            })
          : new Response(null, { status: 202 });
      });
      const errors: unknown[] = [];
      const bv = new Bivrotha({
        baseUrl: "https://e/",
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
        remoteConfig: false,
        flushAt: 1,
        retry: { maxRetries: 3, baseMs: 0, maxMs: 0 },
        sleep: async () => {},
        onError: (e: unknown) => void errors.push(e),
        logger: { warn: () => {}, error: () => {} },
      } as never);
      for (const s of c.steps) {
        if (s.do === "track") await bv.track(s.name ?? "e", {}, { accountId: "u" });
        else if (s.do === "flush") await bv.flush();
        else if (s.do === "advance")
          continue; // a server client holds no queue, so time changes nothing
        else throw new Error(`unknown step ${s.do}`);
      }
      expect(f).toHaveBeenCalledTimes(c.expect.requests);
      if (c.expect.errors) expect(errors).toMatchObject(c.expect.errors);
    });
});
