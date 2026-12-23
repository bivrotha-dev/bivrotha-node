// AJ-48: the adminAddresses section of sdk/conformance.json, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: "setAddress" | "listAddresses" | "removeAddress"; network?: string; id?: string };
  exchanges: { request: Record<string, unknown>; status: number; response: unknown }[];
  result: unknown;
}
const cases = (whole as unknown as { adminAddresses: { cases: Case[] } }).adminAddresses.cases;

describe("shared conformance suite: adminAddresses", () => {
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
      const { op, network = "", id = "" } = c.call;
      const out =
        op === "setAddress"
          ? await a.addresses.setAddress("p1", { network, id })
          : op === "listAddresses"
            ? await a.addresses.listAddresses("p1")
            : await a.addresses.removeAddress("p1", network);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});
