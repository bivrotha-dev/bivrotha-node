import { describe, expect, it, vi } from "vitest";
import {
  Bivrotha,
  type RecommendReasonCode,
  type RecommendRequest,
  type RecommendResponse,
  type RecommendStrategy,
} from "./index.js";

const json = (b: unknown) => new Response(JSON.stringify(b));
const client = (f: typeof fetch) =>
  new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f });

describe("recommend contract (RC-2, RC-3, RC-5, RC-6)", () => {
  it("sends the lookalike context, consent and a typed fields list as written", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ items: [] }));
    const req: RecommendRequest = {
      strategy: "lookalike",
      catalog: "shop",
      context: { referrer: "https://www.google.com/", utm: { source: "google" }, localHour: 21 },
      consent: { purposes: ["personalization_site"] },
      fields: ["id", "title", "price", "currency"],
    };
    await client(f).recommend(req);
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({ ...req, timeoutMs: 950 });
  });

  it("the stated place still rides in context next to the lookalike keys", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ items: [] }));
    const req: RecommendRequest = {
      subject: "u1",
      context: { country: "CA", subdivision: "CA-QC", localHour: 9 },
    };
    await client(f).recommend(req);
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body)).context).toEqual(req.context);
  });

  it("types lookalike as a strategy and the 21 reason codes as one union", () => {
    const s: RecommendStrategy = "lookalike";
    const codes: RecommendReasonCode[] = [
      "interests",
      "viewed_together",
      "bought_together",
      "similar",
      "trending",
      "popular",
      "popular_in_segment",
      "new_for_you",
      "recently_viewed",
      "back_in_stock",
      "price_dropped",
      "newest",
      "recently_updated",
      "lookalike",
      "pinned",
      "candidate",
      "stated_preference",
      "interest",
      "followed_owner",
      "more_from_owner",
      "exploration",
    ];
    const r: Pick<RecommendResponse, "strategy" | "fallback"> = {
      strategy: s,
      fallback: "insufficient_support",
    };
    expect(codes).toHaveLength(21);
    expect(r.strategy).toBe("lookalike");
  });
});
