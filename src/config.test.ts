import { expect, it } from "vitest";
import { admits, redact } from "./config.js";
import { parseRetryAfter } from "./errors.js";
import { purposeName, purposeWire } from "./purposes.js";

it("admits applies the browser document: kill switch, disabled, allow, deny and sampling", () => {
  expect(admits(undefined, "a")).toBe(true);
  expect(admits({ enabled: false }, "a")).toBe(false);
  expect(admits({ disabledEvents: ["a"] }, "a")).toBe(false);
  expect(admits({ allowEvents: ["a", "b_*"] }, "b_x")).toBe(true);
  expect(admits({ allowEvents: ["a"] }, "c")).toBe(false);
  expect(admits({ denyEvents: ["debug_*"] }, "debug_1")).toBe(false);
  expect(admits({ denyEvents: ["*.internal"] }, "x.internal")).toBe(false);
  expect(admits({ sampling: { events: { a: 0.5 } } }, "a", () => 0.4)).toBe(true);
  expect(admits({ sampling: { events: { a: 0.5 } } }, "a", () => 0.6)).toBe(false);
  expect(admits({ sampling: { default: 0 } }, "z", () => 0)).toBe(false);
  expect(admits({ sampling: { default: 0, events: { z: 1 } } }, "z", () => 0.99)).toBe(true);
});

it("redact removes listed keys", () => {
  expect(redact({ redact: ["email"] }, { email: "x", n: 1 })).toEqual({ n: 1 });
});

it("purposes accept both forms and the British spelling", () => {
  expect(purposeName("PURPOSE_ANALYTICS")).toBe("analytics");
  expect(purposeName("personalisation")).toBe("personalization");
  expect(purposeName("necessary")).toBe("security"); // alias, as on the edge (internal/purpose)
  expect(purposeName("functional")).toBeUndefined(); // CS-26: a CMP category, not a purpose
  expect(purposeWire("clean_room")).toBe("PURPOSE_CLEAN_ROOM");
  expect(() => purposeWire("nope")).toThrow();
});

it("parseRetryAfter reads seconds and dates", () => {
  expect(parseRetryAfter("3")).toBe(3);
  expect(parseRetryAfter(new Date(10_000).toUTCString(), 5_000)).toBe(5);
  expect(parseRetryAfter("soon")).toBeUndefined();
  expect(parseRetryAfter(null)).toBeUndefined();
});
