// The server cases of the `dedupeId` section of sdk/conformance.d/in-p19.json (IN-37).
import { describe, expect, it } from "vitest";
import fragment from "../testdata/conformance.d/in-p19.json" with { type: "json" };
import { dedupeAttrs } from "./index";

describe("shared conformance suite: dedupeId", () => {
  for (const c of fragment.dedupeId.cases.filter((x) => x.scope === "server")) {
    it(c.name, () => {
      const id = "id" in c ? (c.id as string) : "x".repeat((c as { idLength: number }).idLength);
      if (c.expect.throws) expect(() => dedupeAttrs(id)).toThrow(TypeError);
      else expect(dedupeAttrs(id)).toEqual({ $dedupe_id: id });
    });
  }
});
