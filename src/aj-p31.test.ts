import { describe, expect, it } from "vitest";
import vectors from "../testdata/flags-v2-vectors.json" with { type: "json" };
import { type Decision, type EvalContext, evaluateIn, evaluateWith, type Flag } from "./flags.js";

type Case = { name: string; flag: string; ctx: EvalContext; expect: Decision };
const v5 = (vectors as unknown as { v5: { flags: Flag[]; cases: Case[] } }).v5;

describe("flags level 4 vectors (AJ-74)", () => {
  it.each(v5.cases)("$name", (c) => {
    // the vectors predate `rule_id` (AJ-71), which flags.test.ts covers
    const { rule_id: _ruleId, ...got } = evaluateIn(v5.flags, c.flag, c.ctx) ?? {};
    expect(got).toEqual(c.expect);
  });

  it("takes the flags as a list, a Map or a record", () => {
    const c = v5.cases[0] as Case;
    const want = evaluateIn(v5.flags, c.flag, c.ctx);
    const map = new Map(v5.flags.map((f) => [f.key, f]));
    const rec = Object.fromEntries(map);
    expect(evaluateIn(map, c.flag, c.ctx)).toEqual(want);
    expect(evaluateIn(rec, c.flag, c.ctx)).toEqual(want);
    expect(evaluateIn(v5.flags, "no_such_flag", c.ctx)).toBeUndefined();
  });

  it("without the other flags a prerequisite is not met", () => {
    const f = v5.flags.find((x) => x.key === "needs_base_on") as Flag;
    const ctx = { subject: "alice", personalization: true };
    expect(evaluateWith(f, ctx).exposure).toBe(false);
    expect(evaluateWith(f, ctx, v5.flags).exposure).toBe(true);
  });

  it("two flags of one exclusion group never assign the same id", () => {
    let left = 0;
    let right = 0;
    for (let i = 0; i < 1000; i++) {
      const ctx = { subject: `user-${i}`, personalization: true };
      const a = evaluateIn(v5.flags, "layer_left", ctx)?.exposure ?? false;
      const b = evaluateIn(v5.flags, "layer_right", ctx)?.exposure ?? false;
      expect(a && b).toBe(false);
      left += a ? 1 : 0;
      right += b ? 1 : 0;
    }
    expect(left).toBeGreaterThan(300);
    expect(right).toBeGreaterThan(300);
  });
});
