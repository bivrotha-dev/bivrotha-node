import { describe, expect, it } from "vitest";
import { TOUCH_ID_MAX, touchAttrs } from "./touch.js";

describe("touchAttrs (MK-53)", () => {
  it("names the type and the id", () => {
    expect(touchAttrs("partner", "srv_42")).toEqual({ type: "partner", id: "srv_42" });
  });
  it("keeps the campaign and the details", () => {
    expect(touchAttrs("creator", "kim", { campaign: "unboxing", meta: { slot: "a" } })).toEqual({
      type: "creator",
      id: "kim",
      campaign: "unboxing",
      meta: { slot: "a" },
    });
  });
  it("leaves out an empty meta", () => {
    expect(touchAttrs("partner", "p", { meta: {} })).toEqual({ type: "partner", id: "p" });
  });
  it("refuses a bad type or an id over the limit", () => {
    expect(() => touchAttrs("Partner", "p")).toThrow(TypeError);
    expect(() => touchAttrs("partner", "")).toThrow(TypeError);
    expect(() => touchAttrs("partner", "x".repeat(TOUCH_ID_MAX + 1))).toThrow(TypeError);
    expect(touchAttrs("partner", "x".repeat(TOUCH_ID_MAX)).id).toHaveLength(TOUCH_ID_MAX);
  });
});
