import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bivrotha, type ProfileChange } from "./index.js";

interface Case {
  name: string;
  call: { opts: Record<string, string> };
  request: { method: string; path: string; query: Record<string, string> };
  status: number;
  response: unknown;
  result: { changes: ProfileChange[]; next: string };
}
const file = JSON.parse(
  readFileSync(new URL("../testdata/conformance.d/f-p40.json", import.meta.url), "utf8"),
) as { membershipCause: { cases: Case[] } };

describe("membership cause conformance (AJ-30)", () => {
  for (const c of file.membershipCause.cases) {
    it(c.name, async () => {
      const seen: { method: string; path: string; query: Record<string, string> }[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: String(init?.method),
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(c.response), { status: c.status });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const out = await bv.changes(c.call.opts);
      expect(out).toEqual(c.result);
      expect(seen).toEqual([c.request]);
      const first = out.changes[0];
      if (first?.kind === "audience_entered") expect(first.detail.cause).toBe("event");
    });
  }
});
