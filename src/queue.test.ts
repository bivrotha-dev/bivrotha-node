import { describe, expect, it, vi } from "vitest";
import { Bivrotha } from "./index.js";

const ok = () => new Response("{}", { status: 202 });
const body = (c: unknown[] | undefined) =>
  JSON.parse(String((c?.[1] as RequestInit | undefined)?.body));
const base = {
  baseUrl: "https://e",
  apiKey: "k",
  consent: ["analytics"] as const,
  remoteConfig: false,
  sleep: async () => {},
};

describe("background queue", () => {
  it("batches by flushAt and sends to /v1/batch", async () => {
    const f = vi.fn<typeof fetch>(async () => ok());
    const c = new Bivrotha({ ...base, fetch: f, flushAt: 3, flushIntervalMs: 60_000 });
    await c.track("a", {});
    await c.track("b", {});
    expect(f).not.toHaveBeenCalled();
    expect(c.pending).toBe(2);
    await c.track("c", {});
    await c.flush();
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/batch");
    expect(body(f.mock.calls[0]).events.map((e: { eventName: string }) => e.eventName)).toEqual([
      "a",
      "b",
      "c",
    ]);
    await c.shutdown();
  });

  it("flushes on the interval", async () => {
    vi.useFakeTimers();
    try {
      const f = vi.fn<typeof fetch>(async () => ok());
      const c = new Bivrotha({ ...base, fetch: f, flushAt: 100, flushIntervalMs: 1000 });
      await c.track("a", {});
      await vi.advanceTimersByTimeAsync(1001);
      expect(f).toHaveBeenCalledTimes(1);
      await c.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops past maxQueueSize and reports it", async () => {
    const onError = vi.fn();
    const f = vi.fn<typeof fetch>(async () => ok());
    const c = new Bivrotha({ ...base, fetch: f, flushAt: 100, maxQueueSize: 2, onError });
    await c.track("a", {});
    await c.track("b", {});
    await c.track("c", {});
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "queue_full" }), {
      op: "track",
      events: 1,
    });
    await c.shutdown();
    expect(body(f.mock.calls[0]).events).toHaveLength(2);
  });

  it("reports a failed batch to onError and never rejects flush", async () => {
    const onError = vi.fn();
    const f = vi.fn<typeof fetch>(
      async () => new Response('{"error":"invalid_envelope"}', { status: 400 }),
    );
    const c = new Bivrotha({ ...base, fetch: f, flushAt: 1, onError });
    await c.track("a", {});
    await expect(c.flush()).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "invalid_envelope" }), {
      op: "flush",
      events: 1,
    });
  });

  it("children share one queue", async () => {
    const f = vi.fn<typeof fetch>(async () => ok());
    const c = new Bivrotha({ ...base, fetch: f, flushAt: 10, consent: [] });
    await c.withConsent(["analytics"]).track("a", {});
    await c.forRequest({ consent: ["analytics"] }).track("b", {});
    expect(c.pending).toBe(2);
    await c.shutdown();
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("applies the remote kill switch and sampling before sending", async () => {
    const f = vi.fn<typeof fetch>(async (u) =>
      String(u).endsWith("/v1/sdk-config")
        ? new Response(JSON.stringify({ denyEvents: ["debug_*"], redact: ["email"] }), {
            status: 200,
          })
        : ok(),
    );
    const c = new Bivrotha({ ...base, remoteConfig: true, fetch: f, flushAt: 10 });
    await c.track("debug_x", {});
    await c.track("keep", { email: "a@b", n: 1 });
    await c.flush();
    const sent = f.mock.calls.filter((x) => String(x[0]).endsWith("/v1/batch"));
    expect(body(sent[0]).events.map((e: { eventName: string }) => e.eventName)).toEqual(["keep"]);
    expect(body(sent[0]).events[0].attributes).toEqual({ n: 1 });
    await c.shutdown();
  });
});
