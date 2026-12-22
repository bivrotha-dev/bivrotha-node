// PF-96: the adminExternalScores section of sdk/conformance.json, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: {
    op: string;
    name: string;
    subject?: string;
    body?: Record<string, unknown>;
    scores?: Record<string, unknown>[];
  };
  exchanges: { request: Record<string, unknown>; status: number; response: unknown }[];
  result: unknown;
}
const cases = (whole as unknown as { adminExternalScores: { cases: Case[] } }).adminExternalScores
  .cases;

describe("shared conformance suite: adminExternalScores", () => {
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
      const { op, name, subject = "", body = {}, scores = [] } = c.call;
      let out: unknown;
      if (op === "define") out = await a.predictions.putExternal(name, body);
      else if (op === "put") out = await a.predictions.scores.put(name, scores);
      else out = await a.predictions.scores.remove(name, subject);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});
