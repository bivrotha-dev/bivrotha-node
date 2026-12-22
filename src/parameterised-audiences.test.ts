import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bivrotha } from "./index.js";

// MK-9: the cases of sdk/conformance.d/mk-p7.json, run against a recording edge
// biome-ignore lint/suspicious/noExplicitAny: the fixture is JSON
const section: any = JSON.parse(
  readFileSync(new URL("../testdata/conformance.d/mk-p7.json", import.meta.url), "utf8"),
).parameterisedAudiences;

describe("parameterised audiences conformance (MK-9)", () => {
  for (const c of section.cases) {
    it(c.name, async () => {
      const seen: URL[] = [];
      const f: typeof fetch = async (u) => {
        seen.push(new URL(String(u)));
        return new Response(JSON.stringify(c.answer), { status: 200 });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const out = await bv.segments.isMember(c.call.segment, c.call.subject, c.call.where);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.pathname).toBe(c.expect.path);
      expect(Object.fromEntries(seen[0]?.searchParams ?? [])).toEqual(c.expect.query);
      expect(out).toMatchObject(c.returns);
    });
  }
});
