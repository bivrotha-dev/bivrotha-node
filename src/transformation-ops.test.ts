import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";
import { BivrothaError } from "./index.js";

interface Case {
  name: string;
  call: {
    op: string;
    id?: string;
    version?: number;
    minutes?: number;
    ids?: string[];
    query?: Record<string, number>;
  };
  exchanges: {
    request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: { status: number; code: string };
}

describe("shared conformance suite: transformation failures, stats and shadow runs", () => {
  const cases = (whole as unknown as { transformationOps: { cases: Case[] } }).transformationOps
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
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(ex?.response == null ? null : JSON.stringify(ex.response), {
          status: ex?.status ?? 500,
        });
      };
      const t = new Admin({ baseUrl: "https://app", token: "t", fetch: f }).transformations;
      const { op, id = "", version = 0, minutes = 0, ids = [], query } = c.call;
      const run = () => {
        switch (op) {
          case "transformations.failures":
            return t.failures(id, query);
          case "transformations.replayFailures":
            return t.replayFailures(id, ids);
          case "transformations.stats":
            return t.stats(id, query);
          case "transformations.shadowStart":
            return t.shadow.start(id, version, minutes);
          case "transformations.shadowGet":
            return t.shadow.get(id, version);
          case "transformations.shadowStop":
            return t.shadow.stop(id, version);
          default:
            throw new Error(`unknown op ${op}`);
        }
      };
      const out = await run().then(
        (r) => ({ r }),
        (e: unknown) => ({ e }),
      );
      expect(seen).toEqual(c.exchanges.map((x) => ({ query: {}, ...x.request })));
      if (c.error) {
        const e = (out as { e: unknown }).e;
        expect(e).toBeInstanceOf(BivrothaError);
        expect(e).toMatchObject(c.error);
      } else {
        expect((out as { r: unknown }).r).toEqual(c.result);
      }
    });
  }
});
