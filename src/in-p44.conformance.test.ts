// The networkTransparency section of the one conformance file: sdk/conformance.d/in-p44.json.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: string } & Record<string, unknown>;
  exchanges: {
    request: { method: string; path: string; query?: Record<string, string> };
    status: number;
    response: unknown;
  }[];
  result: unknown;
}

describe("shared conformance suite: networkTransparency", () => {
  const { cases } = (whole as unknown as { networkTransparency: { cases: Case[] } })
    .networkTransparency;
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
        });
        const ex = queue.shift();
        return new Response(JSON.stringify(ex?.response), { status: ex?.status ?? 500 });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const { op, ...a } = c.call;
      const run = (): Promise<unknown> => {
        switch (op) {
          case "network.ledger":
            return admin.network.ledger(a as never);
          case "network.contributions":
            return admin.network.contributions(String(a.subject));
          case "network.privacy":
            return admin.network.privacy();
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
        })),
      );
    });
  }
});
