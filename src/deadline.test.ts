import { describe, expect, it, vi } from "vitest";
import { parseServerTiming, withReadMeta } from "./deadline.js";
import { Bivrotha, BivrothaError } from "./index.js";

const timing = "edge;dur=3.2, engine;dur=11.8";
const json = (b: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), { status: 200, headers });
const client = (f: typeof fetch) =>
  new Bivrotha({ baseUrl: "https://e", apiKey: "sec", propertyId: "p1", fetch: f });

describe("Server-Timing", () => {
  it("reads the edge and engine parts, and nothing from a header without both", () => {
    expect(parseServerTiming(timing)).toEqual({ edgeMs: 3.2, engineMs: 11.8 });
    expect(parseServerTiming("engine;dur=2, edge;dur=1")).toEqual({ edgeMs: 1, engineMs: 2 });
    expect(parseServerTiming("edge;dur=3")).toBeUndefined();
    expect(parseServerTiming(null)).toBeUndefined();
  });

  it("a body without either header is returned as it is", () => {
    const body = { known: true };
    expect(withReadMeta(body, new Headers())).toBe(body);
  });
});

describe("timeoutMs on reads", () => {
  it("features sends ?timeoutMs=, and says fallback and serverTiming", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        json(
          { features: [], fallback: "deadline", personalized: false },
          { "server-timing": timing, "x-bivrotha-fallback": "deadline" },
        ),
      );
    const r = await client(f).features("anon-1", ["affinity:*"], {
      purpose: "personalization",
      timeoutMs: 150,
    });
    expect(new URL(String(f.mock.calls[0]?.[0])).searchParams.get("timeoutMs")).toBe("150");
    expect(r.fallback).toBe("deadline");
    expect(r.serverTiming).toEqual({ edgeMs: 3.2, engineMs: 11.8 });
  });

  it("a normal answer has serverTiming and no fallback", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => json({ member: true }, { "server-timing": timing }));
    const r = await client(f).segments.isMember("seg", "u1", { timeoutMs: 100 });
    expect(r).toEqual({ member: true, serverTiming: { edgeMs: 3.2, engineMs: 11.8 } });
  });

  it("profile at the deadline is {known: false, fallback: 'deadline'}", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        json(
          { profile: null, fallback: "deadline", personalized: false },
          { "x-bivrotha-fallback": "deadline" },
        ),
      );
    const r = await client(f).profile("u1", { timeoutMs: 100 });
    expect(r.known).toBe(false);
    expect(r.fallback).toBe("deadline");
    expect("profile" in r).toBe(false);
  });

  it("recommend sends timeoutMs in the body; lookalike in the query, not the body", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ items: [] }));
    await client(f).recommend({ subject: "u1", timeoutMs: 120 });
    // the request asks the edge for its answer 50 ms before the client gives up (RC-77)
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body)).timeoutMs).toBe(70);
    expect(String(f.mock.calls[0]?.[0])).not.toContain("timeoutMs");
    await client(f).lookalike({ localHour: 9 }, { timeoutMs: 120 });
    expect(String(f.mock.calls[1]?.[0])).toContain("?timeoutMs=120");
    expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body)).timeoutMs).toBeUndefined();
  });

  it("refuses a timeoutMs the edge would, before any call", async () => {
    const f = vi.fn<typeof fetch>();
    await expect(
      client(f).features("u1", ["*"], { purpose: "analytics", timeoutMs: 5 }),
    ).rejects.toThrow(/timeoutMs/);
    expect(f).not.toHaveBeenCalled();
  });

  it("gives up 50 ms after the deadline when the edge does not answer", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(
      (_u, init) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener("abort", () => rej(new DOMException("t", "TimeoutError")));
        }),
    );
    const began = Date.now();
    const e = await client(f)
      .profile("u1", { timeoutMs: 20 })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BivrothaError);
    expect(Date.now() - began).toBeLessThan(1000);
    expect(f).toHaveBeenCalledTimes(1); // no retry past the deadline
  });
});
