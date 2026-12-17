import { expect, it } from "vitest";
import { admits, redact } from "./config.js";
import { parseRetryAfter } from "./errors.js";
import { purposeName, purposeWire } from "./purposes.js";

it("admits applies kill switch, allow, deny and sampling", () => {
  expect(admits(undefined, "a")).toBe(true);
  expect(admits({ killSwitch: true }, "a")).toBe(false);
  expect(admits({ allow: ["a", "b_*"] }, "b_x")).toBe(true);
  expect(admits({ allow: ["a"] }, "c")).toBe(false);
  expect(admits({ deny: ["debug_*"] }, "debug_1")).toBe(false);
  expect(admits({ sampling: { a: 0.5 } }, "a", () => 0.4)).toBe(true);
  expect(admits({ sampling: { a: 0.5 } }, "a", () => 0.6)).toBe(false);
  expect(admits({ sampling: { "*": 0 } }, "z", () => 0)).toBe(false);
});

it("redact removes listed keys", () => {
  expect(redact({ redact: ["email"] }, { email: "x", n: 1 })).toEqual({ n: 1 });
});

it("purposes accept both forms and the British spelling", () => {
  expect(purposeName("PURPOSE_ANALYTICS")).toBe("analytics");
  expect(purposeName("personalisation")).toBe("personalization");
  expect(purposeName("functional")).toBeUndefined();
  expect(purposeWire("clean_room")).toBe("PURPOSE_CLEAN_ROOM");
  expect(() => purposeWire("nope")).toThrow();
});

it("parseRetryAfter reads seconds and dates", () => {
  expect(parseRetryAfter("3")).toBe(3);
  expect(parseRetryAfter(new Date(10_000).toUTCString(), 5_000)).toBe(5);
  expect(parseRetryAfter("soon")).toBeUndefined();
  expect(parseRetryAfter(null)).toBeUndefined();
});
