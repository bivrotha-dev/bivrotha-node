import { describe, expect, it } from "vitest";
import {
  disputeClosedAttrs,
  disputeOpenedAttrs,
  RETURN_EVENTS,
  returnRequestedAttrs,
  returnResolvedAttrs,
} from "./returns.js";

describe("return and dispute attributes (MK-108, MK-50)", () => {
  it("names the four events", () => {
    expect(RETURN_EVENTS).toEqual([
      "return_requested",
      "return_resolved",
      "dispute_opened",
      "dispute_closed",
    ]);
  });
  it("builds return_requested", () => {
    expect(returnRequestedAttrs("o-1")).toEqual({ order_id: "o-1" });
    expect(
      returnRequestedAttrs("o-1", { itemId: "sku-9", returnId: "r-1", reason: "damaged" }),
    ).toEqual({ order_id: "o-1", item_id: "sku-9", return_id: "r-1", reason: "damaged" });
    expect(() => returnRequestedAttrs("")).toThrow(TypeError);
    // did_not_fit is a reason of a decision, not of a request
    expect(() => returnRequestedAttrs("o", { reason: "did_not_fit" as never })).toThrow(TypeError);
  });
  it("builds return_resolved with lines", () => {
    expect(returnResolvedAttrs("o-1", "refunded")).toEqual({
      order_id: "o-1",
      outcome: "refunded",
    });
    expect(
      returnResolvedAttrs("o-1", "partial_refund", {
        reason: "damaged",
        items: [{ itemId: "sku-9", reason: "did_not_fit", size: "M" }],
        amount: { amount: "10.00", currency: "USD" },
      }),
    ).toEqual({
      order_id: "o-1",
      outcome: "partial_refund",
      reason: "damaged",
      items: [{ item_id: "sku-9", reason: "did_not_fit", size: "M" }],
      amount: { amount: "10.00", currency: "USD" },
    });
    expect(() => returnResolvedAttrs("o", "lost" as never)).toThrow(TypeError);
    expect(() => returnResolvedAttrs("o", "refunded", { fit: "huge" as never })).toThrow(TypeError);
  });
  it("builds dispute_opened and dispute_closed", () => {
    expect(disputeOpenedAttrs("o-1", "inad", { disputeId: "d-1", role: "seller" })).toEqual({
      order_id: "o-1",
      kind: "inad",
      dispute_id: "d-1",
      role: "seller",
    });
    expect(disputeClosedAttrs("o-1", "split")).toEqual({ order_id: "o-1", in_favour_of: "split" });
    expect(() => disputeOpenedAttrs("o-1", "nope" as never)).toThrow(TypeError);
    expect(() => disputeClosedAttrs("o-1", "buyer", { role: "x" as never })).toThrow(TypeError);
  });
});
