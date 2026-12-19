import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  groupListQuery,
  PROFILE_SECTIONS,
  sectionOptionParams,
  sectionSelection,
} from "./profile-sections.js";

// The registry file is in the monorepo only; the public mirror has no data/ directory.
const registry = new URL("../../../data/profile-sections.json", import.meta.url);

describe("profile sections", () => {
  it.skipIf(!existsSync(registry))("are the registry's sections, in its order", () => {
    const fx = JSON.parse(readFileSync(registry, "utf8")) as { sections: { name: string }[] };
    expect([...PROFILE_SECTIONS]).toEqual(fx.sections.map((s) => s.name));
  });

  it("include accepts the audience spelling and refuses an unknown name with the valid ones", () => {
    expect(sectionSelection(["interests", "audience", "groups"])).toEqual({
      include: "interests,audience,groups",
    });
    expect(() => sectionSelection(["interest"])).toThrow(/valid sections: traits, preferences/);
  });

  it("keys are capped at 50 entries of 256 characters", () => {
    expect(sectionSelection(undefined, ["interest.*", "trait.plan"])).toEqual({
      keys: "interest.*,trait.plan",
    });
    expect(() => sectionSelection(undefined, Array(51).fill("a"))).toThrow(/at most 50/);
    expect(() => sectionSelection(undefined, ["a".repeat(257)])).toThrow(/256/);
    expect(() => sectionSelection(undefined, ["a,b"])).toThrow(/comma/);
  });
});

describe("section options", () => {
  it("scope is merged or property; anything else is refused (PF-17)", () => {
    expect(sectionOptionParams({ scope: "property" })).toEqual([["scope", "property"]]);
    expect(sectionOptionParams({})).toEqual([]);
    expect(() => sectionOptionParams({ scope: "tenant" as never })).toThrow(/scope is/);
  });

  it("become the API's query parameters", () => {
    expect(
      sectionOptionParams({
        interests: { limit: 500, minScore: 0, prefix: ["private/brand/", "fashion/"] },
        lastEvents: { limit: 0 },
      }),
    ).toEqual([
      ["interests.limit", "500"],
      ["interests.minScore", "0"],
      ["interests.prefix", "private/brand/,fashion/"],
      ["lastEvents.limit", "0"],
    ]);
    expect(sectionOptionParams()).toEqual([]);
  });

  it("refuse out-of-range values before any call", () => {
    for (const bad of [
      { interests: { limit: 0 } },
      { interests: { limit: 501 } },
      { interests: { limit: 1.5 } },
      { interests: { minScore: 1.1 } },
      { interests: { minScore: Number.NaN } },
      { interests: { prefix: Array(11).fill("a/") } },
      { interests: { prefix: ["a".repeat(257)] } },
      { lastEvents: { limit: 51 } },
      { lastEvents: { limit: -1 } },
    ])
      expect(() => sectionOptionParams(bad), JSON.stringify(bad)).toThrow(RangeError);
  });
});

describe("group list filters", () => {
  it("send kind, member, role and traits", () => {
    const q = groupListQuery({
      kind: ["store", "team"],
      member: "account:42",
      role: "staff",
      traits: { plan: "pro", seats: 5, region: ["eu", "uk"] },
      limit: 20,
      cursor: "c1",
    });
    expect(Object.fromEntries(q)).toEqual({
      kind: "store,team",
      member: "account:42",
      role: "staff",
      "filter[trait.plan]": "pro",
      "filter[trait.seats]": "5",
      "filter[trait.region]": "eu,uk",
      limit: "20",
      cursor: "c1",
    });
  });

  it("refuse a role without a member and more than three traits", () => {
    expect(() => groupListQuery({ role: "staff" })).toThrow(/needs member/);
    expect(() => groupListQuery({ traits: { a: 1, b: 1, c: 1, d: 1 } })).toThrow(/at most 3/);
    expect(groupListQuery().toString()).toBe("");
  });
});
