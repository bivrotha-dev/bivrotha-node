import { describe, expect, it, vi } from "vitest";
import { Bivrotha } from "./index.js";

const ok = (n: number) => new Response(JSON.stringify({ upserted: n }), { status: 200 });

describe("catalog.upsert", () => {
  it("chunks by 1000 against the management API with the server key", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_u, i) => ok(JSON.parse(String(i?.body)).items.length));
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "bvk_x", propertyId: "p1", fetch: f });
    const items = Array.from({ length: 1500 }, (_, i) => ({ id: `i${i}` }));
    expect(await c.catalog.upsert(items, { catalog: "shop" })).toEqual({ upserted: 1500 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://app.bivrotha.com/api/v1/catalogs/items");
    const init = f.mock.calls[0]?.[1];
    expect(init?.method).toBe("PUT");
    expect((init?.headers as Record<string, string> | undefined)?.authorization).toBe(
      "Bearer bvk_x",
    );
    expect(JSON.parse(String(init?.body))).toMatchObject({ catalog: "shop", mode: "upsert" });
  });

  it("honours managementUrl; a one-chunk replace is a single request", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => ok(1));
    const c = new Bivrotha({ apiKey: "k", managementUrl: "https://m.example/", fetch: f });
    await c.catalog.upsert([{ id: "a" }], { mode: "replace" });
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://m.example/api/v1/catalogs/items");
  });

  it("replaces a large catalog through a session: begin, chunks, commit (REC-3)", async () => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    const f = vi.fn<typeof fetch>().mockImplementation(async (u, i) => {
      if (String(u).endsWith("/replace")) return json({ replaceId: "r1" });
      if (String(u).endsWith("/replace/commit")) return json({ deleted: 7, kept: 1001 });
      return ok(JSON.parse(String(i?.body)).items.length);
    });
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    const many = Array.from({ length: 1001 }, (_, i) => ({ id: `${i}` }));
    expect(await c.catalog.upsert(many, { mode: "replace" })).toEqual({
      upserted: 1001,
      deleted: 7,
    });
    const urls = f.mock.calls.map((x) => String(x[0]).replace("https://app.bivrotha.com", ""));
    expect(urls).toEqual([
      "/api/v1/catalogs/items/replace",
      "/api/v1/catalogs/items",
      "/api/v1/catalogs/items",
      "/api/v1/catalogs/items/replace/commit",
    ]);
    expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toMatchObject({ replaceId: "r1" });
  });

  it("aborts the session when a chunk fails, so nothing is deleted", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async (u, i) => {
      if (String(u).endsWith("/replace")) {
        return new Response(JSON.stringify({ replaceId: "r1" }), { status: 200 });
      }
      if (i?.method === "PUT") return new Response("{}", { status: 400 });
      return new Response("{}", { status: 200 });
    });
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    const many = Array.from({ length: 1001 }, (_, i) => ({ id: `${i}` }));
    await expect(c.catalog.upsert(many, { mode: "replace" })).rejects.toThrow();
    const last = f.mock.calls.at(-1);
    expect(last?.[1]?.method).toBe("DELETE");
    expect(String(last?.[0])).toContain("/replace?replaceId=r1");
  });
});
