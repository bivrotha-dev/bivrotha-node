// AJ-64, AJ-65: the adminScores section of sdk/conformance.json, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: {
    op: string;
    name?: string;
    subject?: string;
    query?: Record<string, unknown>;
    patch?: object;
  };
  exchanges: { request: Record<string, unknown>; status: number; response: unknown }[];
  result: unknown;
}
const cases = (whole as unknown as { adminScores: { cases: Case[] } }).adminScores.cases;

describe("shared conformance suite: adminScores", () => {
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
          ...(init?.body
            ? { body: JSON.parse(String(init.body)) }
            : { query: Object.fromEntries(url.searchParams) }),
        });
        return new Response(JSON.stringify(ex?.response ?? {}), { status: ex?.status ?? 500 });
      };
      const a = new Admin({ baseUrl: "https://app", token: "t", orgId: "o1", fetch: f });
      const { op, name = "", subject = "", query = {}, patch = {} } = c.call;
      let out: unknown;
      if (op === "changeSettings") out = await a.profiles.changeSettings.set(patch);
      else {
        const it =
          op === "scoresList"
            ? a.predictions.scores.list(name, query)
            : a.predictions.scores.history(name, subject, query);
        const rows: unknown[] = [];
        for await (const r of it) rows.push(r);
        out = rows;
      }
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});
