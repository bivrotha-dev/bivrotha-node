import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, RateLimitError } from "./index.js";

const POLICY = "500;w=1;burst=5000;scope=import_events";

const refusal = (retryAfter: number, scope = "import_events") =>
  new Response(
    JSON.stringify({
      error: "rate_limited",
      message: "rate limit reached",
      retryable: true,
      retryAfter,
      scope,
      limit: 500,
      burst: 5000,
      requestId: "r1",
    }),
    {
      status: 429,
      headers: { "retry-after": String(retryAfter), "content-type": "application/json" },
    },
  );

const ok = (accepted: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ accepted, requestId: "r2" }), { status: 202, headers });

interface Seen {
  method: string;
  path: string;
  key: string | undefined;
  body: string;
}

/** A client over a scripted edge: answers in order, records requests and the waits it made. */
function client(answers: (() => Response)[]) {
  const seen: Seen[] = [];
  const sleeps: number[] = [];
  const f: typeof fetch = async (u, init) => {
    const h = (init?.headers ?? {}) as Record<string, string>;
    seen.push({
      method: String(init?.method ?? "GET"),
      path: new URL(String(u)).pathname,
      key: h["idempotency-key"],
      body: String(init?.body ?? ""),
    });
    return (answers.shift() ?? (() => ok(0)))();
  };
  const bv = new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    consent: ["analytics"],
    fetch: f,
    sleep: async (ms) => void sleeps.push(ms),
    remoteConfig: false,
    retry: { maxRetries: 0 },
  });
  return { bv, seen, sleeps };
}

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    event: `e${i}`,
    occurredAt: "2026-01-01T00:00:00Z",
    subject: { accountId: "u_1" },
    purpose: "analytics" as const,
  }));

describe("importEvents pacing (EV-99)", () => {
  it("waits out Retry-After and resends the same chunk with the same ids and key", async () => {
    const { bv, seen, sleeps } = client([() => refusal(2), () => ok(2)]);
    const r = await bv.importEvents(rows(2));
    expect(r.accepted).toBe(2);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.body).toBe(seen[0]?.body);
    expect(seen[0]?.key).toBeTruthy();
    expect(seen[1]?.key).toBe(seen[0]?.key);
    expect(sleeps).toEqual([2000]);
  });

  it("gives up after 10 resends and throws the 429", async () => {
    const { bv, seen, sleeps } = client(
      Array.from({ length: 20 }, () => () => refusal(1, "import_backlog")),
    );
    const err = await bv.importEvents(rows(1)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).scope).toBe("import_backlog");
    expect(seen).toHaveLength(11);
    expect(sleeps).toHaveLength(10);
  });

  it("does not resend a chunk the edge refused for another reason", async () => {
    const { bv, seen } = client([
      () => new Response(JSON.stringify({ error: "bad_batch" }), { status: 400 }),
    ]);
    await expect(bv.importEvents(rows(1))).rejects.toMatchObject({ status: 400 });
    expect(seen).toHaveLength(1);
  });

  it("waits until the events bucket holds the next chunk", async () => {
    const { bv, seen, sleeps } = client([
      () =>
        ok(1000, {
          "ratelimit-limit": "500",
          "ratelimit-remaining": "200",
          "ratelimit-reset": "10",
          "ratelimit-policy": POLICY,
        }),
      () => ok(1000),
    ]);
    const r = await bv.importEvents(rows(2000));
    expect(r.accepted).toBe(2000);
    expect(seen).toHaveLength(2);
    expect(sleeps).toEqual([2000]); // (1000 - 200) / 500, rounded up
  });

  it("ignores the numbers of a request bucket", async () => {
    const { bv, sleeps } = client([
      () =>
        ok(1000, {
          "ratelimit-limit": "200",
          "ratelimit-remaining": "150",
          "ratelimit-reset": "1",
          "ratelimit-policy": '200;w=5;name="import_property"',
        }),
      () => ok(1000),
    ]);
    await bv.importEvents(rows(2000));
    expect(sleeps).toEqual([]);
  });
});

describe("importStatus (EV-Q3)", () => {
  it("reads GET /v1/import/status", async () => {
    const status = {
      queued: 1200,
      oldestQueuedAt: "2026-12-19T09:58:30Z",
      processedLastMinute: 600,
      estimatedSecondsToDrain: 120,
      requestId: "r1",
    };
    const { bv, seen } = client([() => new Response(JSON.stringify(status), { status: 200 })]);
    expect(await bv.importStatus()).toEqual(status);
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /v1/import/status"]);
  });

  it("answers an empty backlog when the client is disabled", async () => {
    const bv = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      disabled: true,
      remoteConfig: false,
    });
    expect(await bv.importStatus()).toMatchObject({ queued: 0, estimatedSecondsToDrain: 0 });
  });
});

interface PacingCase {
  name: string;
  call: { op: "import" | "importStatus"; events?: number };
  exchanges: {
    request: { method: string; path: string };
    status: number;
    headers: Record<string, string>;
    response: unknown;
  }[];
  minSleepsMs: number[];
  sameChunk: boolean;
  result: Record<string, unknown>;
}

// the shared cases (sdk/conformance.d/ev-p45.json, merged into conformance.json)
const shared =
  (whole as unknown as { importPacing?: { cases: PacingCase[] } }).importPacing?.cases ?? [];

describe("shared conformance suite: import pacing", () => {
  for (const c of shared) {
    it(c.name, async () => {
      const { bv, seen, sleeps } = client(
        c.exchanges.map(
          (x) => () =>
            new Response(JSON.stringify(x.response), {
              status: x.status,
              headers: x.headers,
            }),
        ),
      );
      if (c.call.op === "importStatus") {
        expect(await bv.importStatus()).toEqual(c.result);
      } else {
        const r = await bv.importEvents(rows(c.call.events ?? 0));
        for (const [k, v] of Object.entries(c.result)) expect(r[k as keyof typeof r]).toBe(v);
      }
      expect(seen.map((s) => ({ method: s.method, path: s.path }))).toEqual(
        c.exchanges.map((x) => x.request),
      );
      expect(sleeps).toHaveLength(c.minSleepsMs.length);
      for (const [i, min] of c.minSleepsMs.entries()) expect(sleeps[i]).toBeGreaterThanOrEqual(min);
      if (c.sameChunk) {
        expect(seen[1]?.body).toBe(seen[0]?.body);
        expect(seen[1]?.key).toBe(seen[0]?.key);
      }
    });
  }
});
