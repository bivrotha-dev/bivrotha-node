// CS-50: rights.viewToken (sdk/conformance.d/cs-p22.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.d/cs-p22.json";
import { Admin } from "./admin.js";

describe("shared conformance suite: preference centre view token", () => {
  for (const c of whole.rightsViewToken.cases) {
    it(c.name, async () => {
      const seen: { method: string; url: URL; body: unknown }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: String(init?.method),
          url: new URL(String(u)),
          body: JSON.parse(String(init?.body ?? "null")),
        });
        return new Response(JSON.stringify(c.respond.body), { status: c.respond.status });
      };
      const { op: _op, ...b } = c.call;
      const r = await new Admin({ token: "t", fetch: f, baseUrl: "https://app/" }).rights.viewToken(
        b,
      );
      expect(seen).toHaveLength(1);
      expect(seen[0]?.method).toBe(c.expect.method);
      expect(seen[0]?.url.pathname).toBe(c.expect.path);
      expect(seen[0]?.body).toMatchObject(c.expect.body);
      expect(r).toMatchObject(c.expect.result);
      expect(r.url).toBe(c.respond.body.url);
    });
  }
});
