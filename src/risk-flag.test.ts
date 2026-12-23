import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import {
  RISK_FLAG_EVENTS,
  type RiskFlagAction,
  type RiskFlagInput,
  riskFlagAttrs,
} from "./risk-flag.js";

describe("riskFlagAttrs (MK-102)", () => {
  it("names the key", () => {
    expect(riskFlagAttrs("set", "third_party_fulfilment")).toEqual({
      key: "third_party_fulfilment",
    });
  });
  it("keeps the reason and, for a set, the reference", () => {
    expect(riskFlagAttrs("set", "k", { reason: "address_mismatch", ref: "case_9" })).toEqual({
      key: "k",
      reason: "address_mismatch",
      ref: "case_9",
    });
    expect(riskFlagAttrs("clear", "k", { ref: "case_9" })).toEqual({ key: "k" });
  });
  it("sends the confirming event and all only for a corroboration", () => {
    expect(riskFlagAttrs("corroborate", "k", { corroboratedByEventId: "ev_1", all: true })).toEqual(
      { key: "k", corroborated_by_event_id: "ev_1", all: true },
    );
    expect(riskFlagAttrs("set", "k", { all: true, corroboratedByEventId: "ev_1" })).toEqual({
      key: "k",
    });
  });
  it("refuses a bad key", () => {
    expect(() => riskFlagAttrs("set", "Bad Key")).toThrow(TypeError);
    expect(() => riskFlagAttrs("set", "")).toThrow(TypeError);
    expect(() => riskFlagAttrs("set", "a".repeat(65))).toThrow(TypeError);
  });
  it("maps the moves to the vocabulary events", () => {
    expect(RISK_FLAG_EVENTS).toEqual({
      set: "risk_flag_set",
      corroborate: "risk_flag_corroborated",
      clear: "risk_flag_cleared",
    });
  });
});

interface Case {
  name: string;
  call: { action: RiskFlagAction; key: string; input?: RiskFlagInput };
  attrs?: Record<string, unknown>;
  throws?: true;
}
const cases = (whole as unknown as { riskFlag: { cases: Case[] } }).riskFlag.cases;

describe("shared conformance suite: riskFlag", () => {
  for (const c of cases) {
    it(c.name, () => {
      const { action, key, input } = c.call;
      if (c.throws) expect(() => riskFlagAttrs(action, key, input)).toThrow(TypeError);
      else expect(riskFlagAttrs(action, key, input)).toEqual(c.attrs);
    });
  }
});
