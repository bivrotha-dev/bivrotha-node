// The profileConfidence section of sdk/conformance.json (PF-121, PF-119): minConfidence and next-questions options.
import { expect, it } from "vitest";
import suite from "../testdata/conformance.json" with { type: "json" };
import {
  type NextQuestionsOptions,
  nextQuestionsParams,
  sectionOptionParams,
} from "./profile-sections.js";

type Case = {
  name: string;
  call: { minConfidence?: number; nextQuestions?: NextQuestionsOptions };
  query?: Record<string, string>;
  error?: string;
};
const cases = (suite as unknown as { profileConfidence: { cases: Case[] } }).profileConfidence
  .cases;

for (const c of cases) {
  it(`profile confidence: ${c.name}`, () => {
    const run = () =>
      c.call.nextQuestions
        ? nextQuestionsParams(c.call.nextQuestions)
        : sectionOptionParams(
            c.call.minConfidence === undefined ? {} : { minConfidence: c.call.minConfidence },
          );
    if (c.error) {
      expect(run).toThrow(c.error);
      return;
    }
    expect(Object.fromEntries(run())).toEqual(c.query);
  });
}
