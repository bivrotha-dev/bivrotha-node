import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Admin } from "./admin.js";

// MK-103 / MK-Q10 / MK-24 / MK-25: the cases of sdk/conformance.d/mk-p20.json, run against a recording server
// biome-ignore lint/suspicious/noExplicitAny: the fixture is JSON
const section: any = JSON.parse(
  readFileSync(new URL("../testdata/conformance.d/mk-p20.json", import.meta.url), "utf8"),
).absentValues;

describe("absent values conformance (MK-103, MK-Q10)", () => {
  for (const c of section.cases) {
    it(c.name, async () => {
      const seen: { method: string; path: string; body: unknown }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: String(init?.method),
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body ?? "null")),
        });
        return new Response(JSON.stringify(c.answer), { status: 200 });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const out = await admin.audiences.update(c.call.id, c.call.body);
      expect(seen).toEqual([c.expect]);
      expect(out).toMatchObject(c.returns);
    });
  }
});
