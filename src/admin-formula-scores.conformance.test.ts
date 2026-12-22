// MK-23: the adminFormulaScores section of sdk/conformance.json, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: {
    op: string;
    name?: string;
    subject?: string;
    limit?: number;
    body?: Record<string, unknown>;
  };
  exchanges: { request: Record<string, unknown>; status: number; response: unknown }[];
  result: unknown;
}
const cases = (whole as unknown as { adminFormulaScores: { cases: Case[] } }).adminFormulaScores
  .cases;

describe("shared conformance suite: adminFormulaScores", () => {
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
      const { op, name = "", subject = "", limit, body = {} } = c.call;
      let out: unknown;
      if (op === "list") out = await a.scores.list();
      else if (op === "put") out = await a.scores.put(name, body);
      else if (op === "remove") out = await a.scores.delete(name);
      else out = await a.scores.values(name, subject, limit == null ? {} : { limit });
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});
