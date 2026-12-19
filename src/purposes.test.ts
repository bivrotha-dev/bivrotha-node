import { describe, expect, it } from "vitest";
import { ambiguousPurpose, purposeName, purposeWire } from "./purposes";

describe("purpose aliases (C2)", () => {
  it("accepts the shared alias set", () => {
    expect(purposeName("marketing")).toBe("advertising");
    expect(purposeName("necessary")).toBe("security");
    expect(purposeName("Personalize")).toBe("personalization");
    expect(purposeName("clean-room")).toBe("clean_room");
    expect(purposeWire("ads")).toBe("PURPOSE_ADVERTISING");
    expect(purposeName("bogus")).toBeUndefined();
  });

  it("refuses functional as a purpose with both readings (CS-26)", () => {
    expect(purposeName("functional")).toBeUndefined();
    expect(ambiguousPurpose("PURPOSE_FUNCTIONAL")).toEqual(["security", "personalization"]);
    expect(ambiguousPurpose("analytics")).toBeUndefined();
    expect(() => purposeWire("functional")).toThrow(/ambiguous.*security.*personalization/);
  });
});
