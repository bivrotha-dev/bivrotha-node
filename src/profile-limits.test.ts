import { describe, expect, it } from "vitest";
import suite from "../testdata/conformance.json";
import { profileLimitsOf } from "./profile-limits.js";

type Case = {
  name: string;
  scope: string;
  warnings: { path?: string; rule?: string }[];
  expect: string[];
};
const cases = (
  suite as unknown as { profileLimitWarning: { cases: Case[] } }
).profileLimitWarning.cases.filter((c) => c.scope === "server");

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

  for (const c of cases)
    it(`conformance: ${c.name}`, () => expect(profileLimitsOf(c.warnings)).toEqual(c.expect));
});
