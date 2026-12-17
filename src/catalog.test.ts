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

  it("honours managementUrl and refuses an oversized replace", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => ok(1));
    const c = new Bivrotha({ apiKey: "k", managementUrl: "https://m.example/", fetch: f });
    await c.catalog.upsert([{ id: "a" }], { mode: "replace" });
    expect(String(f.mock.calls[0]?.[0])).toBe("https://m.example/api/v1/catalogs/items");
    const many = Array.from({ length: 1001 }, (_, i) => ({ id: `${i}` }));
    await expect(c.catalog.upsert(many, { mode: "replace" })).rejects.toThrow(/at most 1000/);
  });
});
