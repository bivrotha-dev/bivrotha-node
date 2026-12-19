import { describe, expect, it, vi } from "vitest";
import { Bivrotha, type ClientOptions } from "./index.js";
import { maxAgeOf, RecommendCache, recommendQuery } from "./recommend-get.js";

const answer = (recId: string) => ({
  recId,
  catalog: "shop",
  strategy: "popular",
  personalized: false,
  items: [{ id: "a", itemId: "a", score: 1, relevance: 1 }],
});
const reply = (b: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), {
    status: 200,
    headers: { etag: '"e1"', "cache-control": "private, max-age=60", ...headers },
  });
const mk = (f: typeof fetch, o: Partial<ClientOptions> = {}) =>
  new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    consent: ["analytics"],
    fetch: f,
    sleep: async () => {},
    remoteConfig: false,
    ...o,
  });
const hdr = (c: unknown[] | undefined, k: string) =>
  ((c?.[1] as RequestInit | undefined)?.headers as Record<string, string> | undefined)?.[k];

describe("recommend without a subject (RC-78)", () => {
  it("is a GET with the options as a query", async () => {
    const f = vi.fn<typeof fetch>(async () => reply(answer("r1")));
    const res = await mk(f).recommend({
      slot: "home",
      limit: 8,
      fields: ["price", "brand"],
      filters: { categories: ["shoes", "boots"], inStock: true },
    });
    expect(res.recId).toBe("r1");
    const [url, init] = f.mock.calls[0] ?? [];
    expect(init?.method).toBe("GET");
    expect(init?.body).toBeUndefined();
    const u = new URL(String(url));
    expect(u.pathname).toBe("/v1/recommend");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      slot: "home",
      limit: "8",
      fields: "price,brand",
      categories: "shoes,boots",
      inStock: "true",
    });
  });

  it("keeps the answer for max-age, with the same recId", async () => {
    const f = vi.fn<typeof fetch>(async () => reply(answer("r1")));
    const c = mk(f);
    const a = await c.recommend({ slot: "home" });
    const b = await c.recommend({ slot: "home" });
    expect(f).toHaveBeenCalledTimes(1);
    expect(b).toBe(a);
    await c.recommend({ slot: "other" });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("revalidates a stale answer with If-None-Match and keeps it on 304", async () => {
    vi.useFakeTimers();
    try {
      const f = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply(answer("r1")))
        .mockResolvedValueOnce(
          new Response(null, { status: 304, headers: { "cache-control": "private, max-age=60" } }),
        )
        .mockResolvedValueOnce(reply(answer("r2"), { etag: '"e2"' }));
      const c = mk(f);
      expect((await c.recommend({ slot: "home" })).recId).toBe("r1");
      vi.advanceTimersByTime(61_000);
      expect((await c.recommend({ slot: "home" })).recId).toBe("r1");
      expect(hdr(f.mock.calls[1], "if-none-match")).toBe('"e1"');
      // fresh again for another minute after the 304
      expect((await c.recommend({ slot: "home" })).recId).toBe("r1");
      expect(f).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(61_000);
      expect((await c.recommend({ slot: "home" })).recId).toBe("r2");
      expect(hdr(f.mock.calls[2], "if-none-match")).toBe('"e1"');
    } finally {
      vi.useRealTimers();
    }
  });

  it("recommendCache: false asks the edge every time and sends no validator", async () => {
    const f = vi.fn<typeof fetch>(async () => reply(answer("r1")));
    const c = mk(f, { recommendCache: false });
    await c.recommend({ slot: "home" });
    await c.recommend({ slot: "home" });
    expect(f).toHaveBeenCalledTimes(2);
    expect(hdr(f.mock.calls[1], "if-none-match")).toBeUndefined();
  });

  it("does not keep an answer the edge sent without an ETag", async () => {
    const f = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(answer("r1")), { status: 200 }),
    );
    const c = mk(f);
    await c.recommend({ slot: "home" });
    await c.recommend({ slot: "home" });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("stays a POST with a subject or with options a query cannot carry", async () => {
    for (const req of [
      { subject: "s1", slot: "home" },
      { candidateIds: ["a", "b"] },
      { slot: "home", seenIds: ["a"] },
      { slot: "home", context: { country: "US" } },
      { slot: "home", rules: { pin: ["a"] } },
      { slot: "home", filters: { excludeIds: ["a"] } },
      { slot: "home", filters: { brands: ["A, B"] } },
    ] as const) {
      const f = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(answer("r1"))));
      await mk(f).recommend(req as never);
      expect(f.mock.calls[0]?.[1]?.method, JSON.stringify(req)).toBe("POST");
    }
  });
});

describe("recommendQuery, maxAgeOf and RecommendCache", () => {
  it("builds the query in a fixed order and refuses what only POST can carry", () => {
    expect(recommendQuery({ limit: 3, slot: "home" })).toBe("slot=home&limit=3");
    expect(recommendQuery({})).toBe("");
    expect(recommendQuery({ personalWeight: 0.5 })).toBeUndefined();
    expect(recommendQuery({ purpose: "personalization" })).toBeUndefined();
  });
  it("reads max-age", () => {
    expect(maxAgeOf("public, max-age=60, stale-while-revalidate=300")).toBe(60);
    expect(maxAgeOf("private, no-store")).toBe(0);
    expect(maxAgeOf("max-age=30, no-cache")).toBe(0);
    expect(maxAgeOf(null)).toBe(0);
  });
  it("evicts the least recently used answer past its size", () => {
    const c = new RecommendCache<number>(2);
    const e = (body: number) => ({ etag: "x", freshUntil: 0, body });
    c.set("a", e(1));
    c.set("b", e(2));
    c.get("a"); // a is now the most recent
    c.set("c", e(3));
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")?.body).toBe(1);
    expect(c.length).toBe(2);
  });
});
