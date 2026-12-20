import { describe, expect, it } from "vitest";
import { profileLimitsOf } from "./profile-limits.js";

describe("profile limit warnings (PF-112)", () => {
  it("reads the limits a receipt says the subject is at", () => {
    const w = [
      { path: "subject", rule: "profile.limit_reached:traits_per_profile" },
      { path: "subject", rule: "profile.limit_reached:traits_per_profile" },
      { path: "eventName", rule: "unknown_field" },
    ];
    expect(profileLimitsOf(w)).toEqual(["traits_per_profile"]);
    expect(profileLimitsOf(undefined)).toEqual([]);
  });
});
