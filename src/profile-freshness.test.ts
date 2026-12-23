// PF-8: the freshness section is asked for by name (sdk/conformance.d/pf-p5.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

interface Case {
  name: string;
  call: { op: string; subject: string; opts: { include?: string[]; purpose?: Purpose } };
  expect: { method: string; path: string; query: Record<string, string> };
}

describe("shared conformance suite: profile freshness", () => {
  const cases = (whole as unknown as { profileFreshness: { cases: Case[] } }).profileFreshness
    .cases;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: { method: string; url: URL }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({ method: String(init?.method), url: new URL(String(u)) });
        return new Response("{}", { status: 200 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      await bv.profile(c.call.subject, c.call.opts as never);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.method).toBe(c.expect.method);
      expect(seen[0]?.url.pathname).toBe(c.expect.path);
      for (const [q, v] of Object.entries(c.expect.query))
        expect(seen[0]?.url.searchParams.get(q)).toBe(v);
    });
  }
});
