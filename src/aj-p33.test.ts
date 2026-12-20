import { describe, expect, it, vi } from "vitest";
import { FLAGS_USAGE_MAX_ROWS, type Flag, FlagUsage, LocalFlags } from "./flags.js";
import { createTestClient } from "./testing.js";

describe("flag usage counters (AJ-75)", () => {
  it("sends the counts of a minute in one request and starts over", async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(async (_rows: unknown) => undefined);
      const u = new FlagUsage(send, undefined, 60_000);
      u.count("a", "on");
      u.count("a", "on");
      u.count("a", "off");
      await vi.advanceTimersByTimeAsync(59_000);
      expect(send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]?.[0]).toEqual([
        { key: "a", variant: "on", n: 2 },
        { key: "a", variant: "off", n: 1 },
      ]);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("splits more than the maximum rows and reports a failed send without throwing", async () => {
    const send = vi.fn(async (_rows: unknown[]) => {
      throw new Error("down");
    });
    const onError = vi.fn();
    const u = new FlagUsage(send, onError);
    for (let i = 0; i < FLAGS_USAGE_MAX_ROWS + 1; i++) u.count(`f${i}`, "on");
    await u.flush();
    expect(send.mock.calls.map((c) => c[0].length)).toEqual([FLAGS_USAGE_MAX_ROWS, 1]);
    expect(onError).toHaveBeenCalledTimes(2);
    u.close();
  });

  const flag = { key: "k", enabled: true, default_variant: "control", variants: [] };
  const local = (usage?: boolean) => {
    const posts: unknown[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        return new Response("{}", { status: 202 });
      }
      return new Response(JSON.stringify({ version: 1, flags: [flag] }), { status: 200 });
    });
    const f = new LocalFlags(
      {
        baseUrl: "https://edge",
        headers: { authorization: "Bearer t" },
        fetch: fetch as unknown as typeof globalThis.fetch,
        sleep: async () => {},
        consented: () => true,
        exposure: async () => true,
      },
      { mode: "manual", ...(usage === undefined ? {} : { usage }) },
    );
    return { f, posts };
  };

  it("LocalFlags counts a served decision and sends it to /v1/flags/usage", async () => {
    const { f, posts } = local();
    await f.ready();
    f.evaluate("k", { anonymousId: "u1" });
    await f.flushUsage();
    expect(posts).toEqual([
      {
        url: "https://edge/v1/flags/usage",
        body: { counts: [{ key: "k", variant: "control", n: 1 }] },
      },
    ]);
    f.close();
  });

  it("usage: false sends nothing", async () => {
    const { f, posts } = local(false);
    await f.ready();
    f.evaluate("k", { anonymousId: "u1" });
    await f.flushUsage();
    expect(posts).toEqual([]);
    f.close();
  });
});

describe("client usage counters (AJ-75)", () => {
  const checkout = {
    key: "checkout",
    enabled: true,
    default_variant: "control",
    variants: [{ key: "control", weight: 1 }],
  } as Flag;
  const posts = (t: ReturnType<typeof createTestClient>) =>
    t.edge.requests.filter((r) => r.method === "POST" && r.path.startsWith("/v1/flags/usage"));

  it("counts each read once, not the exposure of a read, and sends on shutdown", async () => {
    const t = createTestClient({ flags: { pollMs: 0, usage: true } });
    t.edge.flags = [checkout];
    await t.client.flag("checkout", "u1");
    await t.client.flag("checkout", "u1");
    await t.client.flagExposed("checkout", "u1");
    await t.client.shutdown();
    expect(posts(t).map((p) => p.body)).toEqual([
      { counts: [{ key: "checkout", variant: "control", n: 2 }] },
    ]);
  });

  it("usage: false sends nothing", async () => {
    const t = createTestClient({ flags: { pollMs: 0, usage: false } });
    t.edge.flags = [checkout];
    await t.client.flag("checkout", "u1");
    await t.client.shutdown();
    expect(posts(t)).toEqual([]);
  });

  it("a flag the client could not serve is not counted", async () => {
    const t = createTestClient({ flags: { pollMs: 0, usage: true }, consent: [] });
    t.edge.flags = [checkout];
    await t.client.flag("checkout", "u1");
    await t.client.flag("missing", "u1");
    await t.client.shutdown();
    expect(posts(t)).toEqual([]);
  });
});
