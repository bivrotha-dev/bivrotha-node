// The rules section of the one conformance file (EV-35), on a fake edge.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, BivrothaError } from "./index.js";

interface RulesCase {
  name: string;
  call: { op: "rules"; code?: string };
  exchanges: {
    request: { method: string; path: string; query: Record<string, string> };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: { status: number; code: string };
}

describe("shared conformance suite: rules", () => {
  for (const c of (whole as unknown as { rules: { cases: RulesCase[] } }).rules.cases) {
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
        const e = await bv.rules(c.call.code).then(
          () => null,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(BivrothaError);
        expect(e).toMatchObject(c.error);
      } else expect(await bv.rules(c.call.code)).toEqual(c.result);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
    });
  }
});
