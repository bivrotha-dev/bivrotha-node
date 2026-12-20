import { describe, expect, it } from "vitest";
import { parseNotice } from "./errors.js";

const h = (v?: string) => new Headers(v === undefined ? {} : { "Bivrotha-Notice": v });

describe("Bivrotha-Notice (OP-91)", () => {
  it("reads one notice", () => {
    expect(parseNotice(h("limits; effective=2027-01-18; id=2026-12-19:limits:OP-7:OP-Q4"))).toEqual(
      [{ kind: "limits", effective: "2027-01-18", id: "2026-12-19:limits:OP-7:OP-Q4" }],
    );
  });

  it("reads several, with or without an id", () => {
    expect(
      parseNotice(
        h(
          "gating; effective=2027-01-18; id=2026-12-19-plan-gate-grace, pricing; effective=2027-03-01",
        ),
      ),
    ).toEqual([
      { kind: "gating", effective: "2027-01-18", id: "2026-12-19-plan-gate-grace" },
      { kind: "pricing", effective: "2027-03-01" },
    ]);
  });

  it("is undefined when the answer has none or the value is not a notice", () => {
    expect(parseNotice(h())).toBeUndefined();
    expect(parseNotice(h("nonsense"))).toBeUndefined();
    expect(parseNotice(h("limits; id=x"))).toBeUndefined();
  });
});
