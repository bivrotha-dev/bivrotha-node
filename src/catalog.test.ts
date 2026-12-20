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

describe("catalog.upsert skipped (RC-25)", () => {
  it("sums skipped across chunks and omits the key when nothing was skipped", async () => {
    const stale = {
      id: "a",
      reason: "stale",
      storedUpdatedAt: "2026-12-19T10:00:05.000Z",
      storedVersion: null,
    };
    const f = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        async () => new Response(JSON.stringify({ upserted: 1000, skipped: [stale] })),
      )
      .mockImplementationOnce(async () => new Response(JSON.stringify({ upserted: 5 })));
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    const items = Array.from({ length: 1005 }, (_, i) => ({ id: `i${i}`, version: 3 }));
    expect(await c.catalog.upsert(items)).toEqual({ upserted: 1005, skipped: [stale] });
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body)).items[0]).toMatchObject({ version: 3 });
    f.mockImplementation(async () => new Response(JSON.stringify({ upserted: 1 })));
    expect(await c.catalog.upsert([{ id: "a" }])).toEqual({ upserted: 1 });
  });
});

describe("catalog.patch (RC-24)", () => {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

  it("PATCHes in chunks of 1000 and joins updated, notFound and skipped", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => json({ updated: 1000, notFound: ["x"] }))
      .mockImplementationOnce(async () =>
        json({
          updated: 1,
          notFound: [],
          skipped: [{ id: "z", reason: "stale", storedUpdatedAt: null, storedVersion: 9 }],
        }),
      );
    const c = new Bivrotha({ apiKey: "k", managementUrl: "https://m.example", fetch: f });
    const items = Array.from({ length: 1001 }, (_, i) => ({ id: `i${i}`, price: 10 }));
    const r = await c.catalog.patch(items, { catalog: "shop" });
    expect(r).toEqual({
      updated: 1001,
      notFound: ["x"],
      skipped: [{ id: "z", reason: "stale", storedUpdatedAt: null, storedVersion: 9 }],
    });
    expect(f).toHaveBeenCalledTimes(2);
    const init = f.mock.calls[0]?.[1];
    expect(String(f.mock.calls[0]?.[0])).toBe("https://m.example/api/v1/catalogs/items");
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toMatchObject({ catalog: "shop" });
    expect(JSON.parse(String(init?.body)).items).toHaveLength(1000);
  });

  it("sends null to clear and nothing for an empty list", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => json({ updated: 1, notFound: [] }));
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    expect(await c.catalog.patch([])).toEqual({ updated: 0, notFound: [] });
    expect(f).not.toHaveBeenCalled();
    await c.catalog.patch([{ id: "a", brand: null, attributes: { color: null } }]);
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
      catalog: "default",
      items: [{ id: "a", brand: null, attributes: { color: null } }],
    });
  });
});

describe("catalog.import (RC-27)", () => {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 202 });
  const imp = (status: string) => ({ id: "j1", status, progress: { linesRead: 1 } });

  it("queues an import and reads its status", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => json({ id: "j1", status: "queued", statusUrl: "/x" }))
      .mockImplementationOnce(async () => json(imp("running")));
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    expect(
      await c.catalog.import({ url: "https://f.example/a.ndjson.gz", catalog: "shop" }),
    ).toMatchObject({
      id: "j1",
      status: "queued",
    });
    expect(String(f.mock.calls[0]?.[0])).toBe(
      "https://app.bivrotha.com/api/v1/catalogs/items/import",
    );
    expect(f.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
      url: "https://f.example/a.ndjson.gz",
      catalog: "shop",
    });
    await c.catalog.importStatus("j 1");
    expect(String(f.mock.calls[1]?.[0])).toBe(
      "https://app.bivrotha.com/api/v1/catalogs/items/import?id=j%201",
    );
  });

  it("waitForImport polls until the import has ended", async () => {
    const seq = ["queued", "running", "succeeded"];
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => json(imp(seq.shift() ?? "succeeded")));
    const c = new Bivrotha({ apiKey: "k", fetch: f, sleep: async () => {} });
    expect((await c.catalog.waitForImport("j1", { intervalMs: 1 })).status).toBe("succeeded");
    expect(f).toHaveBeenCalledTimes(3);
    f.mockImplementation(async () => json(imp("running")));
    await expect(c.catalog.waitForImport("j1", { timeoutMs: 0 })).rejects.toThrow(/still running/);
  });
});

describe("catalog replace scope and delete (RC-37, RC-38)", () => {
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

  it("sends owner and force on a single-request replace", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => ok(1));
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    await c.catalog.upsert([{ id: "a", owner: "s9" }], {
      mode: "replace",
      owner: "s9",
      force: true,
    });
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toMatchObject({
      mode: "replace",
      owner: "s9",
      force: true,
    });
  });

  it("opens an owner session, takes over, and commits with force", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async (u, i) => {
      if (String(u).endsWith("/replace")) return json({ replaceId: "r1" });
      if (String(u).endsWith("/replace/commit")) return json({ deleted: 2, kept: 1001 });
      return ok(JSON.parse(String(i?.body)).items.length);
    });
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    const many = Array.from({ length: 1001 }, (_, i) => ({ id: `${i}`, owner: "s9" }));
    await c.catalog.upsert(many, { mode: "replace", owner: "s9", takeover: true, force: true });
    const bodies = f.mock.calls.map((x) => JSON.parse(String(x[1]?.body)));
    expect(bodies[0]).toEqual({ catalog: "default", owner: "s9", takeover: true });
    expect(bodies[1].owner).toBeUndefined();
    expect(bodies[1].replaceId).toBe("r1");
    expect(bodies[3]).toEqual({ catalog: "default", replaceId: "r1", force: true });
  });

  it("surfaces a 409 from the guard and aborts the session", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async (u, i) => {
      if (String(u).endsWith("/replace")) return json({ replaceId: "r1" });
      if (String(u).endsWith("/replace/commit"))
        return json(
          { type: "x", title: "t", status: 409, error: "replace_would_delete_too_much" },
          409,
        );
      if (i?.method === "DELETE") return json({ ok: true });
      return ok(1);
    });
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    const many = Array.from({ length: 1001 }, (_, i) => ({ id: `${i}` }));
    await expect(c.catalog.upsert(many, { mode: "replace" })).rejects.toMatchObject({
      status: 409,
    });
    expect(f.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
  });

  it("deletes by filter with dryRun and by ids in chunks", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_u, i) =>
        json(
          JSON.parse(String(i?.body)).dryRun ? { catalog: "shop", wouldDelete: 3 } : { deleted: 1 },
        ),
      );
    const c = new Bivrotha({ apiKey: "k", fetch: f });
    expect(
      await c.catalog.delete({ catalog: "shop", filter: { owner: "s9" }, dryRun: true }),
    ).toEqual({ catalog: "shop", wouldDelete: 3 });
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
      catalog: "shop",
      filter: { owner: "s9" },
      dryRun: true,
    });
    const ids = Array.from({ length: 1001 }, (_, i) => `${i}`);
    expect(await c.catalog.delete({ catalog: "shop", ids })).toEqual({
      catalog: "shop",
      deleted: 2,
    });
    expect(f).toHaveBeenCalledTimes(3);
  });
});
