// The listEnvelope section of the one conformance file (DX-87): sdk/conformance.json, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: "list"; path: string; query?: Record<string, string> };
  exchanges: {
    request: { method: string; path: string; query: Record<string, string> };
    accept: string;
    status: number;
    response: unknown;
  }[];
  result: unknown;
}

describe("shared conformance suite: list envelope", () => {
  const cases = (whole as unknown as { listEnvelope: { cases: Case[] } }).listEnvelope.cases;
  for (const c of cases) {
    it(c.name, async () => {
      const queue = [...c.exchanges];
      const seen: unknown[] = [];
      const accepts: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        accepts.push((init?.headers as Record<string, string>)?.accept);
        return new Response(JSON.stringify(ex?.response), { status: ex?.status ?? 500 });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const out = await admin.keys.list({ propertyId: c.call.query?.propertyId ?? "" });
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(accepts).toEqual(c.exchanges.map((x) => x.accept));
      expect(out).toEqual(c.result);
    });
  }
});
