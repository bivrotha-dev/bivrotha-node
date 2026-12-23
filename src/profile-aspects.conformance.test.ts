// The profileSections section of sdk/conformance.json (PF-1, PF-2): include and keys of a profile read.
import { expect, it } from "vitest";
import suite from "../testdata/conformance.json" with { type: "json" };
import { sectionSelection } from "./profile-sections.js";

type Case = {
  name: string;
  call: { include?: string[]; keys?: string[] };
  query?: Record<string, string>;
  error?: string;
};
const cases = (suite as unknown as { profileSections: { cases: Case[] } }).profileSections.cases;

for (const c of cases) {
  it(`profile sections: ${c.name}`, () => {
    const run = () => sectionSelection(c.call.include, c.call.keys);
    if (c.error) {
      expect(run).toThrow(c.error);
      return;
    }
    expect(run()).toEqual(c.query);
  });
}
