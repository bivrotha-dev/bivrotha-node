// OP-95, OP-96: the compliance feed and the DPA PDF (sdk/conformance.d/op-p48.json).
import { describe, expect, it } from "vitest";
import section from "../testdata/conformance.d/op-p48.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: "legal.compliance" | "legal.dpaPdf"; version?: string; orgId?: string };
  exchanges: {
    request: { method: string; path: string; query?: Record<string, string> };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: { status: number; code: string };
}

describe("shared conformance suite: legal compliance and DPA PDF", () => {
  for (const c of (section as unknown as Record<string, { cases: Case[] }>)["legal-compliance"]
    ?.cases ?? []) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const ex = c.exchanges[0];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method ?? "GET",
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(ex?.response), { status: ex?.status ?? 200 });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const run = () =>
        c.call.op === "legal.compliance"
          ? admin.legal.compliance()
          : admin.legal.dpaPdf(c.call.version ?? "", c.call.orgId ? { orgId: c.call.orgId } : {});
      if (c.error) {
        await expect(run()).rejects.toMatchObject({ status: c.error.status, code: c.error.code });
      } else expect(await run()).toEqual(c.result);
      expect(seen).toEqual([{ query: {}, ...ex?.request }]);
    });
  }
});
