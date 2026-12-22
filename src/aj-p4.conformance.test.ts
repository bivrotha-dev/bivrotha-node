// AJ-12: the audiencePropertyScope section of sdk/conformance.json, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: "create" | "update"; id?: string; body: Parameters<Admin["audiences"]["create"]>[0] };
  exchanges: { request: Record<string, unknown>; status: number; response: unknown }[];
  result: unknown;
}
const cases = (whole as unknown as { audiencePropertyScope: { cases: Case[] } })
  .audiencePropertyScope.cases;

describe("shared conformance suite: audiencePropertyScope", () => {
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
        return new Response(JSON.stringify(ex?.response ?? {}), { status: ex?.status ?? 500 });
      };
      const a = new Admin({ baseUrl: "https://app", token: "t", orgId: "o1", fetch: f });
      const out =
        c.call.op === "create"
          ? await a.audiences.create(c.call.body)
          : await a.audiences.update(
              c.call.id ?? "",
              c.call.body as Parameters<Admin["audiences"]["update"]>[1],
            );
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});
