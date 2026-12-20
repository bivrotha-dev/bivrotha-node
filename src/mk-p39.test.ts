import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Admin } from "./admin.js";

// MK-62 / MK-103: the audienceFromTemplate cases of sdk/conformance.d/mk-p39.json, run against a recording server
// biome-ignore lint/suspicious/noExplicitAny: the fixture is JSON
const section: any = JSON.parse(
  readFileSync(new URL("../testdata/conformance.d/mk-p39.json", import.meta.url), "utf8"),
).audienceFromTemplate;

describe("audience from a template conformance (MK-62)", () => {
  for (const c of section.cases) {
    it(c.name, async () => {
      const seen: { method: string; path: string; body: unknown }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: String(init?.method),
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body ?? "null")),
        });
        return new Response(JSON.stringify(c.answer), { status: 201 });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      expect(c.call.op).toBe("audiences.create");
      const out = await admin.audiences.create(c.call.body);
      expect(seen).toEqual([c.expect]);
      expect(out).toMatchObject(c.returns);
    });
  }
});
