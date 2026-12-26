import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Envelope, type QueueStore } from "./index.js";
import { fileQueueStore } from "./queue-file.js";
import { redisQueueStore } from "./queue-redis.js";
import { memoryEdge } from "./testing.js";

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

describe("durable queue (DX-38)", () => {
  const mk = (edge: ReturnType<typeof memoryEdge>, o: Record<string, unknown> = {}) =>
    new Bivrotha({
      ...base,
      baseUrl: "https://edge.test",
      fetch: edge.fetch,
      flushAt: 2,
      flushIntervalMs: 60_000,
      ...o,
    });

  it("keeps an outage's events in a file and a second client sends each once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bv-outbox-"));
    try {
      const down = memoryEdge();
      down.failNext(503, 40);
      const a = mk(down, { queueStore: fileQueueStore({ dir }) });
      for (const n of ["p1", "p2", "p3"]) await a.track("purchase", { n });
      await a.shutdown();
      // the start-up drain may already have taken part of the file; what it has not handed out stays
      // in .draining and is read first by the next take, so the outbox is both files
      const read = (name: string) =>
        readFile(join(dir, name), "utf8").then(
          (t) => t.trim().split("\n").filter(Boolean),
          () => [] as string[],
        );
      const lines = [
        ...(await read("bivrotha-outbox.jsonl.draining")),
        ...(await read("bivrotha-outbox.jsonl")),
      ];
      expect(lines).toHaveLength(3);

      const up = memoryEdge();
      const b = mk(up, { queueStore: fileQueueStore({ dir }) });
      await b.flush();
      await b.shutdown();
      const ids = up.events.map((e) => e.eventId);
      expect(ids.sort()).toEqual(lines.map((l) => (JSON.parse(l) as Envelope).eventId).sort());
      expect(new Set(ids).size).toBe(3);
      await expect(stat(join(dir, "bivrotha-outbox.jsonl"))).rejects.toThrow();
      await expect(stat(join(dir, "bivrotha-outbox.jsonl.draining"))).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("replays a leftover .draining file first and refuses past maxBytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bv-outbox-"));
    try {
      const store = fileQueueStore({ dir, maxBytes: 600 });
      const e = (n: number) => ({ eventId: `e${n}`, eventName: "x", attributes: {} }) as Envelope;
      await store.push([e(1), e(2), e(3)]);
      expect(await store.size?.()).toBe(3);
      expect((await store.take(1)).map((x) => x.eventId)).toEqual(["e1"]);
      await store.push([e(4)]);
      expect((await store.take(10)).map((x) => x.eventId)).toEqual(["e2", "e3"]);
      expect((await store.take(10)).map((x) => x.eventId)).toEqual(["e4"]);
      expect(await store.take(10)).toEqual([]);
      await expect(store.push(Array.from({ length: 20 }, (_, i) => e(i)))).rejects.toThrow(
        /outbox full/,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("works against a Redis-shaped client", async () => {
    const list: string[] = [];
    const store = redisQueueStore(
      {
        rpush: async (_k, ...v) => list.push(...v),
        lpop: async (_k, n) => (list.length ? list.splice(0, n) : null),
        llen: async () => list.length,
      },
      { maxLen: 3 },
    );
    const e = (n: number) => ({ eventId: `e${n}` }) as Envelope;
    await store.push([e(1), e(2)]);
    await expect(store.push([e(3), e(4)])).rejects.toThrow(/outbox full/);
    expect(await store.size?.()).toBe(2);
    expect((await store.take(5)).map((x) => x.eventId)).toEqual(["e1", "e2"]);
    expect(await store.take(5)).toEqual([]);
  });

  it("hands onDrop the exact envelopes on overflow, a 400 and a refused push", async () => {
    const onDrop = vi.fn();
    const edge = memoryEdge();
    const c = mk(edge, { maxQueueSize: 1, flushAt: 100, onDrop, onError: () => {} });
    await c.track("a", {});
    await c.track("b", {});
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop.mock.calls[0]?.[0]).toHaveLength(1);
    expect(onDrop.mock.calls[0]?.[0][0].eventName).toBe("b");
    expect(onDrop.mock.calls[0]?.[1]).toBe("queue_full");
    await c.shutdown();

    const bad = memoryEdge();
    bad.failNext(400);
    const stored = vi.fn(async () => {});
    const store: QueueStore = { push: stored, take: async () => [] };
    const d = mk(bad, { onDrop, onError: () => {}, queueStore: store, flushAt: 1 });
    onDrop.mockClear();
    await d.track("c", {});
    await d.flush();
    expect(stored).not.toHaveBeenCalled(); // a 400 would fail again on every replay
    expect(onDrop).toHaveBeenCalledWith(
      [expect.objectContaining({ eventName: "c" })],
      "send_failed",
      expect.objectContaining({ status: 400 }),
    );

    const down = memoryEdge();
    down.failNext(503, 40);
    onDrop.mockClear();
    const full: QueueStore = {
      push: async () => {
        throw new Error("full");
      },
      take: async () => [],
    };
    const f = mk(down, { onDrop, onError: () => {}, queueStore: full, flushAt: 1 });
    await f.track("d", {});
    await f.shutdown();
    expect(onDrop).toHaveBeenCalledWith(
      [expect.objectContaining({ eventName: "d" })],
      "send_failed",
      expect.any(Error),
    );
  });
});

// The `durableQueue` section of the one conformance file (DX-38): sdk/conformance.json.
// The public mirror copies it to testdata/conformance.json and repoints this import (overlay.py).
interface FateCase {
  name: string;
  status: number;
  body?: unknown;
  fate: "stored" | "dropped";
}

describe("durable queue conformance", () => {
  const cases = (whole as unknown as { durableQueue: { cases: FateCase[] } }).durableQueue.cases;
  for (const c of cases) {
    it(c.name, async () => {
      const stored: Envelope[][] = [];
      const store: QueueStore = {
        push: async (b) => void stored.push(b),
        take: async () => [],
      };
      const dropped: [Envelope[], string][] = [];
      const fetchImpl: typeof fetch = async () => {
        if (c.status === 0) throw new TypeError("fetch failed");
        return new Response(JSON.stringify(c.body ?? {}), { status: c.status });
      };
      const bv = new Bivrotha({
        ...base,
        baseUrl: "https://e",
        fetch: fetchImpl,
        flushAt: 1,
        retry: { maxRetries: 0 },
        queueStore: store,
        onDrop: (events, reason) => dropped.push([events, reason]),
        onError: () => {},
      });
      await bv.track("a", {});
      await bv.shutdown();
      if (c.fate === "stored") {
        expect(stored).toHaveLength(1);
        expect(dropped).toEqual([]);
      } else {
        expect(stored).toEqual([]);
        expect(dropped.map((d) => d[1])).toEqual(["send_failed"]);
      }
    });
  }
});
