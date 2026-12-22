// AJ-19, AJ-28: the audienceMembership section of sdk/conformance.json, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: {
    op: "memberCheck" | "startExport" | "export";
    id: string;
    subjects?: string[];
    options?: Record<string, never>;
  };
  exchanges: { request: Record<string, unknown>; status: number; response: unknown }[];
  result: unknown;
}
const cases = (whole as unknown as { audienceMembership: { cases: Case[] } }).audienceMembership
  .cases;

describe("shared conformance suite: audienceMembership", () => {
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
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        const text = typeof ex?.response === "string";
        return new Response(text ? String(ex?.response) : JSON.stringify(ex?.response ?? {}), {
          status: ex?.status ?? 500,
        });
      };
      const a = new Admin({ baseUrl: "https://app", token: "t", orgId: "o1", fetch: f });
      const { op, id, subjects = [], options = {} } = c.call;
      const out =
        op === "memberCheck"
          ? await a.audiences.memberCheck(id, subjects)
          : op === "startExport"
            ? await a.audiences.startExport(id, options)
            : await a.audiences.export(id, options);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});
