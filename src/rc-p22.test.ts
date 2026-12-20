import { describe, expect, it, vi } from "vitest";
import {
  Bivrotha,
  type RecommendFilters,
  type RecommendReasonCode,
  type RecommendRequest,
  type RecommendStrategy,
} from "./index.js";

const json = (b: unknown) => new Response(JSON.stringify(b));
const client = (f: typeof fetch) =>
  new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f });

// RC-52 to RC-54: the typed filters, the preference rule, the from_followed strategy and its reason.
describe("richer filters, owner preferences and from_followed (RC-52, RC-53, RC-54)", () => {
  it("types every filter of the body and sends it as written", async () => {
    const filters: RecommendFilters = {
      categories: ["Shoes"],
      attributes: { size: ["M", "L"], year: { gte: 1990, lt: 2000 }, pieces: 4, vintage: true },
      excludeAttributes: { condition: "poor" },
      excludeOwners: ["seller-9"],
      excludeBrands: ["Acme"],
      excludeCategories: ["Bags"],
      createdSince: "2026-12-01T00:00:00Z",
      hasImage: true,
    };
    const strategy: RecommendStrategy = "from_followed";
    const code: RecommendReasonCode = "followed_owner";
    const req: RecommendRequest = {
      subject: "acct-42",
      catalog: "shop",
      strategy,
      filters,
      rules: { boost: [{ preference: "followed_owners", field: "owner", weight: 0.5 }] },
    };
    const f = vi.fn<typeof fetch>().mockImplementation(async () =>
      json({
        recId: "r",
        catalog: "shop",
        strategy,
        personalized: true,
        items: [
          {
            id: "a",
            itemId: "a",
            score: 1,
            relevance: 1,
            reason: { code, text: "x", owner: "seller-12" },
          },
        ],
      }),
    );
    const res = await client(f).recommend(req);
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toMatchObject({
      strategy: "from_followed",
      filters,
      rules: { boost: [{ preference: "followed_owners", field: "owner", weight: 0.5 }] },
    });
    expect(res.items[0]?.reason.owner).toBe("seller-12");
  });
});
