import { describe, expect, it } from "vitest";
import { feedbackLevel, isSignalLevel, SIGNAL_LEVELS } from "./signal-keys.js";

const answer = {
  signalLevel: "product" as const,
  items: [
    { id: "B2", itemId: "B2", reason: { level: "product" as const } },
    { id: "C1", itemId: "C1", reason: { level: "item" as const } },
    { id: "D1", itemId: "D1", reason: {} },
  ],
};

describe("signal levels (RC-60)", () => {
  it("lists the three levels nearest first", () => {
    expect(SIGNAL_LEVELS).toEqual(["item", "product", "cluster", "group"]);
    expect(isSignalLevel("group")).toBe(true);
    expect(isSignalLevel("cluster")).toBe(true);
    expect(isSignalLevel("group")).toBe(false);
  });

  it("the shown event takes the level of the answer, a click the level of its item", () => {
    expect(feedbackLevel(answer)).toBe("product");
    expect(feedbackLevel(answer, "C1")).toBe("item");
  });

  it("leaves the attribute out when the answer or the item has none", () => {
    expect(feedbackLevel({ items: [] })).toBeUndefined();
    expect(feedbackLevel(answer, "D1")).toBeUndefined();
    expect(feedbackLevel(answer, "nope")).toBeUndefined();
    expect(feedbackLevel({ signalLevel: "other" as never })).toBeUndefined();
  });
});
