import { describe, expect, it } from "vitest";
import { purposeName, purposeWire } from "./purposes";

describe("purpose aliases (C2)", () => {
  it("accepts the shared alias set", () => {
    expect(purposeName("marketing")).toBe("advertising");
    expect(purposeName("functional")).toBe("security");
    expect(purposeName("Personalize")).toBe("personalization");
    expect(purposeName("clean-room")).toBe("clean_room");
    expect(purposeWire("ads")).toBe("PURPOSE_ADVERTISING");
    expect(purposeName("bogus")).toBeUndefined();
  });
});
