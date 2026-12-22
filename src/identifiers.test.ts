import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hashIdentifier, normalizeEmail, normalizePhone, scrubPii } from "./identifiers.js";

type Vec = {
  name: string;
  fn: string;
  kind?: "email" | "phone";
  input: unknown;
  defaultCallingCode?: string;
  allow?: string[];
  deny?: string[];
  expect: unknown;
};
const file = new URL("../testdata/conformance.d/dx-sdk-helpers.json", import.meta.url);
const vectors: Vec[] = JSON.parse(readFileSync(file, "utf8")).identifierHelpers.cases;

describe("conformance: identifierHelpers", () => {
  for (const c of vectors)
    it(c.name, async () => {
      const got =
        c.fn === "normalizeEmail"
          ? normalizeEmail(c.input as string)
          : c.fn === "normalizePhone"
            ? normalizePhone(c.input as string, c.defaultCallingCode)
            : c.fn === "hashIdentifier"
              ? await hashIdentifier(c.kind as "email", c.input as string, c.defaultCallingCode)
              : scrubPii(c.input, { allow: c.allow, deny: c.deny });
      expect(got).toEqual(c.expect);
    });
});
