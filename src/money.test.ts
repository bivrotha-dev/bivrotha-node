import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { money, roundHalfEven, units } from "./money.js";

describe("money (node)", () => {
  it("rounds numbers to the currency's minor unit", () => {
    expect(money(12.3, "eur")).toEqual({ amount: "12.30", currency: "EUR" });
    expect(money(1500, "JPY")).toEqual({ amount: "1500", currency: "JPY" });
    expect(money(-1.5, "KWD")).toEqual({ amount: "-1.500", currency: "KWD" });
  });
  it("keeps decimal strings and rejects the rest", () => {
    expect(money("0.10", "usd").amount).toBe("0.10");
    expect(() => money("ten", "USD")).toThrow(TypeError);
    expect(() => money(1, "dollars")).toThrow(TypeError);
    expect(() => money(Number.NaN, "USD")).toThrow(TypeError);
  });
  it("rounds half to even on the decimal string", () => {
    expect(roundHalfEven("12.355", 2)).toBe("12.36");
    expect(roundHalfEven("-2.675", 2)).toBe("-2.68");
    expect(roundHalfEven("-0.001", 2)).toBe("0.00");
    expect(roundHalfEven("999.995", 2)).toBe("1000.00");
    expect(roundHalfEven("7", 0)).toBe("7");
    expect(money(1e21, "USD").amount).toBe("1000000000000000000000.00");
    expect(money(1e-7, "USD").amount).toBe("0.00");
  });
  it("accepts a three-letter code that is not ISO 4217", () => {
    expect(money(5, "abc")).toEqual({ amount: "5.00", currency: "ABC" });
  });
});

// EV-53: the shared vectors every SDK's money() must reproduce.
describe("conformance: moneyRounding", () => {
  const file = new URL("../testdata/conformance.d/ev-p18.json", import.meta.url);
  interface Case {
    name: string;
    amount: number | string;
    currency: string;
    expect?: string;
    throws?: boolean;
  }
  const section = JSON.parse(readFileSync(file, "utf8")).moneyRounding as { cases: Case[] };
  for (const c of section.cases)
    it(c.name, () => {
      if (c.throws) expect(() => money(c.amount, c.currency)).toThrow(TypeError);
      else expect(money(c.amount, c.currency).amount).toBe(c.expect);
    });
});

// EV-54: the shared vectors every SDK's units() must reproduce.
describe("conformance: unitsHelper", () => {
  const file = new URL("../testdata/conformance.d/f-p21.json", import.meta.url);
  interface Case {
    name: string;
    amount: number | string;
    unit: string;
    expect?: { amount: string; unit: string };
    throws?: boolean;
  }
  const section = JSON.parse(readFileSync(file, "utf8")).unitsHelper as { cases: Case[] };
  for (const c of section.cases)
    it(c.name, () => {
      if (c.throws) expect(() => units(c.amount, c.unit)).toThrow(TypeError);
      else expect(units(c.amount, c.unit)).toEqual(c.expect);
    });
});
