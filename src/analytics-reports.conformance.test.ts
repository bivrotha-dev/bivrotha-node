// AJ-87, AJ-88, AJ-94, AJ-100: the analyticsReports section of sdk/conformance.json, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { route: string; query: Record<string, string | number> };
  exchanges: { request: Record<string, unknown>; status: number; response: unknown }[];
  result: unknown;
}
const cases = (whole as unknown as { analyticsReports: { cases: Case[] } }).analyticsReports.cases;

describe("shared conformance suite: analyticsReports", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const queue = [...c.exchanges];
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(ex?.response ?? {}), { status: ex?.status ?? 500 });
      };
      const a = new Admin({ baseUrl: "https://app", token: "t", orgId: "o1", fetch: f });
      const out = await a.analyticsRead(c.call.route, c.call.query);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});
