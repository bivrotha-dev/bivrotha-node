import { describe, expect, it } from "vitest";
import { money } from "./money.js";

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
});
