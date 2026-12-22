// Token rotation with an overlap, last use and expiry (OP-31): the `tokenRotation` section of the
// one conformance file, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: string } & Record<string, unknown>;
  request: { method: string; path: string; query: Record<string, string>; body?: unknown };
  status: number;
  response: unknown;
  result: unknown;
}
const cases = (whole as unknown as { tokenRotation: { cases: Case[] } }).tokenRotation.cases;

describe("shared conformance suite: tokenRotation", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(c.response), { status: c.status });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const { op, ...a } = c.call;
      const hours = a.overlapHours as number | undefined;
      const o = {
        ...(hours === undefined ? {} : { overlapHours: hours }),
        ...(a.orgId === undefined ? {} : { orgId: String(a.orgId) }),
      };
      const run = (): Promise<unknown> => {
        switch (op) {
          case "tokens.list":
            return admin.tokens.list();
          case "tokens.get":
            return admin.tokens.get(String(a.id));
          case "tokens.rotate":
            return admin.tokens.rotate(String(a.id), o);
          case "tokens.revoke":
            return admin.tokens.revoke(String(a.id));
          case "tokens.serviceAccount.list":
            return admin.tokens.serviceAccount.list(String(a.id), o);
          case "tokens.serviceAccount.rotate":
            return admin.tokens.serviceAccount.rotate(String(a.id), String(a.tokenId), o);
          case "tokens.serviceAccount.revoke":
            return admin.tokens.serviceAccount.revoke(String(a.id), String(a.tokenId), o);
          default:
            throw new Error(`unknown op ${op}`);
        }
      };
      expect(await run()).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }
});
