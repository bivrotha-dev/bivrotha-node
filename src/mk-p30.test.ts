import { describe, expect, it, vi } from "vitest";
import { Bivrotha } from "./index.js";

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

describe("catalog changes and effects (MK-44)", () => {
  it("catalog.changes pages the log by changeId", async () => {
    const page = { items: [{ changeId: 7, change: "price_dropped" }], nextAfter: 7 };
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(page));
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    expect(
      await c.catalog.changes({ catalog: "shop", kind: "price_dropped", after: 3, limit: 50 }),
    ).toEqual(page);
    const url = new URL(String(f.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/api/v1/catalogs/changes");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      catalog: "shop",
      kind: "price_dropped",
      after: "3",
      limit: "50",
    });
    expect(f.mock.calls[0]?.[1]?.method).toBe("GET");
  });

  it("catalog.upsert sends effects only when it is not all", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ upserted: 1 }));
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    await c.catalog.upsert([{ id: "a" }]);
    await c.catalog.upsert([{ id: "a" }], { effects: "profile_only" });
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).not.toHaveProperty("effects");
    expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body)).effects).toBe("profile_only");
  });

  it("catalog.delete sends reason only when it is sold", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ deleted: 1 }));
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    await c.catalog.delete({ ids: ["a"] });
    await c.catalog.delete({ ids: ["a"], reason: "sold" });
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).not.toHaveProperty("reason");
    expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body)).reason).toBe("sold");
  });
});
