import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: "destinations.resume"; id: string };
  exchange: {
    request: { method: string; path: string; query: Record<string, string> };
    status: number;
    response: unknown;
  };
  result: unknown;
}

describe("shared conformance suite: destinationResume (IN-17)", () => {
  for (const c of (whole as unknown as { destinationResume: { cases: Case[] } }).destinationResume
    .cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(c.exchange.response), { status: c.exchange.status });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      expect(await admin.destinations.resume(c.call.id)).toEqual(c.result);
      expect(seen).toEqual([c.exchange.request]);
    });
  }
});
