import { expect, it, vi } from "vitest";
import { adminOpOf } from "./admin.gen.js";
import { Admin } from "./admin.js";
import { Bivrotha } from "./index.js";
import {
  type CallInfo,
  opOf,
  type RequestInfo,
  type ResponseInfo,
  type Tracer,
  type TracerSpan,
} from "./instrument.js";
import { createTestClient, memoryEdge } from "./testing.js";

const TRACE = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

it("opOf names the route of a path, literal routes first", () => {
  expect(opOf("POST", "/v1/batch")).toBe("batch");
  expect(opOf("POST", "/v1/recommend?x=1")).toBe("recommend");
  expect(opOf("GET", "/v1/profiles/u1/features")).toBe("profileFeatures");
  expect(opOf("GET", "/v1/profiles/u1")).toBe("profile");
  expect(opOf("POST", "/v1/profiles/lookup")).toBe("profileLookup");
  expect(opOf("GET", "/v1/events/fates")).toBe("eventFates");
  expect(opOf("GET", "/v1/nothing")).toBeUndefined();
});

it("adminOpOf names the operationId of a management path", () => {
  expect(adminOpOf("GET", "/orgs")).toBeTypeOf("string");
  expect(adminOpOf("get", "/billing")).toBe("getBilling");
  expect(adminOpOf("GET", "/no/such/route")).toBeUndefined();
});

it("one onCall per call, one onRequest/onResponse per attempt, the same idempotency key", async () => {
  const requests: RequestInfo[] = [];
  const responses: ResponseInfo[] = [];
  const calls: CallInfo[] = [];
  const t = createTestClient({
    flushAt: 1,
    onRequest: (r) => requests.push(r),
    onResponse: (r) => responses.push(r),
    onCall: (c) => calls.push(c),
  });
  t.edge.failNext(503, 2);
  await t.client.track("a", {});
  await t.client.flush();

  expect(requests.map((r) => r.attempt)).toEqual([0, 1, 2]);
  expect(responses.map((r) => r.willRetry)).toEqual([true, true, false]);
  expect(responses.map((r) => r.status)).toEqual([503, 503, 202]);
  expect(responses.map((r) => r.ok)).toEqual([false, false, true]);
  expect(calls).toHaveLength(1);
  const key = t.edge.requests.map((r) => r.headers["idempotency-key"]);
  expect(new Set(key).size).toBe(1);
  expect(calls[0]).toMatchObject({
    client: "edge",
    op: "events",
    attempts: 3,
    status: 202,
    ok: true,
    idempotencyKey: key[0],
  });
  expect(calls[0]?.durationMs).toBeGreaterThanOrEqual(0);
  // each attempt carries its own id; the call reports the last, which the edge echoed
  const ids = t.edge.requests.map((r) => r.headers["x-request-id"]);
  expect(new Set(ids).size).toBe(3);
  expect(requests.map((r) => r.requestId)).toEqual(ids);
  expect(calls[0]?.requestId).toBe(ids[2]);
  expect(responses[0]?.error?.status).toBe(503);
});

it("onCall carries the request id the edge returned, and a custom requestId hook is used", async () => {
  const calls: CallInfo[] = [];
  const edge = memoryEdge();
  const bv = new Bivrotha({
    baseUrl: "https://edge.test",
    apiKey: "k",
    consent: ["analytics"],
    remoteConfig: false,
    fetch: edge.fetch,
    requestId: () => "rid-test-12345678",
    onCall: (c) => calls.push(c),
  });
  await bv.recommend({});
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    op: "recommend",
    status: 200,
    attempts: 1,
    requestId: "rid-test-12345678",
  });
  expect(calls[0]?.durationMs).toBeGreaterThanOrEqual(0);
  expect(edge.requests[0]?.headers["x-request-id"]).toBe("rid-test-12345678");
});

it("a failed call carries the requestId on the error, a network failure the id that was sent", async () => {
  const calls: CallInfo[] = [];
  const bv = new Bivrotha({
    baseUrl: "https://edge.test",
    apiKey: "k",
    consent: ["analytics"],
    remoteConfig: false,
    retry: { maxRetries: 0 },
    fetch: (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch,
    onCall: (c) => calls.push(c),
  });
  const err = await bv.recommend({ throwOnError: true }).catch((e: unknown) => e);
  expect(err).toMatchObject({ status: 0, code: "network_error" });
  expect((err as { requestId?: string }).requestId).toBe(calls[0]?.requestId);
  expect(calls[0]).toMatchObject({ ok: false, status: 0, attempts: 1 });
});

it("a throwing hook never fails the request", async () => {
  const boom = () => {
    throw new Error("hook");
  };
  const t = createTestClient({ onRequest: boom, onResponse: boom, onCall: boom });
  await expect(t.client.recommend({})).resolves.toBeDefined();
});

function fakeTracer() {
  const spans: {
    name: string;
    attrs: Record<string, unknown>;
    events: string[];
    status?: number;
    ended: boolean;
  }[] = [];
  const tracer: Tracer = {
    startSpan(name) {
      const rec: (typeof spans)[number] = { name, attrs: {}, events: [], ended: false };
      spans.push(rec);
      const span: TracerSpan = {
        setAttribute: (k, v) => {
          rec.attrs[k] = v;
        },
        addEvent: (n) => void rec.events.push(n),
        setStatus: (s) => {
          rec.status = s.code;
        },
        end: () => {
          rec.ended = true;
        },
        spanContext: () => ({
          traceId: "0af7651916cd43dd8448eb211c80319c",
          spanId: "b7ad6b7169203331",
          traceFlags: 1,
        }),
      };
      return span;
    },
  };
  return { tracer, spans };
}

it("a tracer gets one span per call and its traceparent goes on every attempt", async () => {
  const { tracer, spans } = fakeTracer();
  const t = createTestClient({ flushAt: 1, tracer });
  t.edge.failNext(503);
  await t.client.track("a", {});
  await t.client.flush();
  expect(spans).toHaveLength(1);
  expect(spans[0]?.name).toBe("bivrotha.events");
  expect(spans[0]?.ended).toBe(true);
  expect(spans[0]?.events).toEqual(["bivrotha.attempt", "bivrotha.attempt"]);
  expect(spans[0]?.attrs).toMatchObject({
    "http.request.method": "POST",
    "url.path": "/v1/events",
    "http.response.status_code": 202,
    "bivrotha.attempts": 2,
  });
  expect(spans[0]?.attrs["bivrotha.request_id"]).toBe(t.edge.requests[1]?.headers["x-request-id"]);
  expect(spans[0]?.attrs["bivrotha.idempotency_key"]).toBeTypeOf("string");
  for (const r of t.edge.requests) {
    expect(r.headers.traceparent).toMatch(TRACE);
    expect(r.headers.traceparent).toBe("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
  }
});

it("a traceparent function covers callers without a tracer; an invalid value is not sent", async () => {
  const good = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
  const t = createTestClient({ traceparent: () => good });
  await t.client.recommend({});
  expect(t.edge.requests.at(-1)?.headers.traceparent).toBe(good);
  const bad = createTestClient({ traceparent: () => "nonsense" });
  await bad.client.recommend({});
  expect(bad.edge.requests.at(-1)?.headers.traceparent).toBeUndefined();
});

it("the management client reports the operationId, once, with attempt 0", async () => {
  const calls: CallInfo[] = [];
  const responses: ResponseInfo[] = [];
  const f = vi.fn<typeof fetch>(
    async () =>
      new Response("{}", { status: 200, headers: { "x-request-id": "server-chosen-id-1" } }),
  );
  const a = new Admin({
    token: "t",
    orgId: "o1",
    fetch: f,
    onCall: (c) => calls.push(c),
    onResponse: (r) => responses.push(r),
  });
  await a.billing.get();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    client: "admin",
    op: "getBilling",
    path: "/billing",
    attempts: 1,
    status: 200,
    requestId: "server-chosen-id-1",
  });
  expect(responses[0]).toMatchObject({ attempt: 0, willRetry: false, client: "admin" });
  const sent = f.mock.calls[0]?.[1]?.headers as Record<string, string>;
  expect(sent["x-request-id"]).toBeTypeOf("string");
});

it("a failed management call hands the BivrothaError to the hooks and still throws it", async () => {
  const calls: CallInfo[] = [];
  const f = vi.fn<typeof fetch>(
    async () =>
      new Response('{"error":"forbidden","requestId":"req-from-body-1"}', { status: 403 }),
  );
  const a = new Admin({ token: "t", fetch: f, onCall: (c) => calls.push(c) });
  await expect(a.billing.get()).rejects.toMatchObject({
    status: 403,
    requestId: "req-from-body-1",
  });
  expect(calls[0]).toMatchObject({ ok: false, status: 403, requestId: "req-from-body-1" });
  expect(calls[0]?.error?.code).toBe("forbidden");
});
