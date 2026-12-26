// The networkBenchmarks section of the one conformance file: sdk/conformance.d/in-p45.json.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: string } & Record<string, unknown>;
  exchanges: {
    request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result: unknown;
}

describe("shared conformance suite: networkBenchmarks", () => {
  const { cases } = (whole as unknown as { networkBenchmarks: { cases: Case[] } })
    .networkBenchmarks;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method ?? "GET",
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        const ex = queue.shift();
        return new Response(JSON.stringify(ex?.response), { status: ex?.status ?? 500 });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const { op, ...a } = c.call;
      const run = (): Promise<unknown> => {
        switch (op) {
          case "benchmarks.get":
            return admin.benchmarks.get(a as never);
          case "benchmarks.contribute":
            return admin.benchmarks.contribute(a as never);
          case "benchmarks.proposeMetric":
            return admin.benchmarks.proposeMetric(a as never);
          default:
            throw new Error(`unknown op ${op}`);
        }
      };
      expect(await run()).toEqual(c.result);
      expect(seen).toEqual(
        c.exchanges.map((e) => ({
          method: e.request.method,
          path: e.request.path,
          query: e.request.query ?? {},
          ...(e.request.body ? { body: e.request.body } : {}),
        })),
      );
    });
  }
});
