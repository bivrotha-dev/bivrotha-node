// MK-4: getGroup returns the group's own profile block (sdk/conformance.d/f-p9.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

interface Case {
  name: string;
  call: { op: string; group: string; purpose?: string };
  reply: Record<string, unknown>;
  expect: {
    method: string;
    path: string;
    query?: Record<string, string>;
    result: Record<string, unknown>;
  };
}

describe("shared conformance suite: group profile", () => {
  for (const c of (whole as unknown as { groupProfile: { cases: Case[] } }).groupProfile.cases) {
    it(c.name, async () => {
      const seen: { method: string; url: URL }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({ method: String(init?.method), url: new URL(String(u)) });
        return new Response(JSON.stringify(c.reply), { status: 200 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"] as Purpose[],
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
        flushAt: 1,
      });
      const out = await bv.getGroup(
        c.call.group,
        c.call.purpose ? { purpose: c.call.purpose } : {},
      );
      expect(seen).toHaveLength(1);
      expect(seen[0]?.method).toBe(c.expect.method);
      expect(seen[0]?.url.pathname).toBe(c.expect.path);
      for (const [k, v] of Object.entries(c.expect.query ?? {}))
        expect(seen[0]?.url.searchParams.get(k)).toBe(v);
      expect(out).toMatchObject(c.expect.result);
    });
  }
});
