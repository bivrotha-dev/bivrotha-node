// The changeFeedExpiry section of the one conformance file (PF-108), read from its fragment so it runs
// before the merged sdk/conformance.json is rebuilt: on a fake edge.
import { describe, expect, it } from "vitest";
import fragment from "../testdata/conformance.d/pf-p20.json";
import { Bivrotha, CursorExpiredError, type ProfileChange } from "./index.js";

interface Case {
  name: string;
  call: { op: "changes"; opts: Record<string, unknown> };
  exchanges: {
    request: { method: string; path: string; query: Record<string, string> };
    status: number;
    response: unknown;
  }[];
  result?: string[];
  error?: Record<string, unknown>;
}

describe("shared conformance suite: change feed expiry", () => {
  const cases = (fragment as unknown as { changeFeedExpiry: { cases: Case[] } }).changeFeedExpiry
    .cases;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      if (c.error) {
        const e = await bv.changes(c.call.opts as never).then(
          () => null,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(CursorExpiredError);
        expect(e).toMatchObject(c.error);
      } else {
        const out = await bv.changes(c.call.opts as never);
        expect(out.changes.map((x: ProfileChange) => x.kind)).toEqual(c.result);
      }
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
    });
  }
});
