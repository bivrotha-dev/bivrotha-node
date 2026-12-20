import { describe, expect, it } from "vitest";
import { dedupeAttrs } from "./dedupe";

describe("dedupeAttrs (IN-37)", () => {
  it("is the attribute the ad destinations read", () => {
    expect(dedupeAttrs("pixel-77")).toEqual({ $dedupe_id: "pixel-77" });
    expect(dedupeAttrs("x".repeat(256)).$dedupe_id).toHaveLength(256);
  });
  it("refuses an empty, over-long or non-string id", () => {
    expect(() => dedupeAttrs("")).toThrow(TypeError);
    expect(() => dedupeAttrs("x".repeat(257))).toThrow(TypeError);
    // @ts-expect-error not a string
    expect(() => dedupeAttrs(5)).toThrow(TypeError);
  });
});
