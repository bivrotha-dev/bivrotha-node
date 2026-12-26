import { describe, expect, it, vi } from "vitest";
import { Bivrotha } from "./index.js";

describe("resolve", () => {
  it("asks who a person is by any id, and pages many", async () => {
    const bodies: { ids?: unknown; subjects?: unknown[] }[] = [];
    const fetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      return Response.json(
        body.subjects
          ? { results: body.subjects.map(() => ({ profileId: null })) }
          : { profileId: "p1", confidence: 1, ids: {}, links: [] },
      );
    });
    const bv = new Bivrotha({
      baseUrl: "https://e/",
      apiKey: "bvk_example",
      propertyId: "p",
      fetch: fetch as typeof globalThis.fetch,
      remoteConfig: false,
    });
    expect((await bv.resolve([{ kind: "atlas_user", id: "u1" }])).profileId).toBe("p1");
    const many = await bv.resolveMany(
      Array.from({ length: 1001 }, (_, i) => [{ kind: "account", id: `u${i}` }]),
    );
    expect(many).toHaveLength(1001);
    expect(bodies.map((b) => b.subjects?.length)).toEqual([undefined, 1000, 1]);
  });
});
