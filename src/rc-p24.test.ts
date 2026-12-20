import { describe, expect, it, vi } from "vitest";
import { Bivrotha, type RecommendRequest, type RecommendStrategy } from "./index.js";

const json = (b: unknown) => new Response(JSON.stringify(b));

describe("recommend anchors, owner rails and exploration (RC-56, RC-57, RC-Q4)", () => {
  it("sends itemIds, excludeAnchors and rules.explore as written", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ items: [] }));
    const strategy: RecommendStrategy = "more_from_owner";
    const req: RecommendRequest = {
      strategy,
      catalog: "shop",
      itemIds: ["a", { id: "b", weight: 2 }],
      filters: { excludeAnchors: false },
      rules: { explore: { share: 0.2 } },
    };
    await new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      consent: ["analytics"],
      fetch: f,
    }).recommend(req);
    const body = JSON.parse(String(f.mock.calls[0]?.[1]?.body));
    expect(body.itemIds).toEqual(req.itemIds);
    expect(body.filters).toEqual({ excludeAnchors: false });
    expect(body.rules).toEqual({ explore: { share: 0.2 } });
  });
});
