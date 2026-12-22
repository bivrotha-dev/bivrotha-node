// CS-44: the cases of sdk/conformance.d/cs-p21.json (requests that reach the platform directly),
// run on a fake management API. The merged sdk/conformance.json carries the same cases.
import { describe, expect, it } from "vitest";
import cases from "../testdata/conformance.d/cs-p21.json";
import { Admin } from "./admin.js";
import { BivrothaError } from "./errors.js";

interface Case {
  name: string;
  call: { op: string; id?: string; orgId?: string; [k: string]: unknown };
  exchanges: { request: Record<string, unknown>; status: number; response: unknown }[];
  result?: unknown;
  error?: { status: number; code: string };
}

describe("shared conformance suite: rights policy and decisions", () => {
  for (const c of (cases as unknown as { management: { cases: Case[] } }).management.cases) {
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
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const { op, id, ...a } = c.call;
      const run = () => {
        switch (op) {
          case "rights.getPolicy":
            return admin.rights.getPolicy(a);
          case "rights.putPolicy":
            return admin.rights.putPolicy(a as never);
          case "rights.decide":
            return admin.rights.decide(String(id), a as never);
        }
        throw new Error(`unmapped op ${op}`);
      };
      const out = await run().then(
        (r) => ({ r }),
        (e: unknown) => ({ e }),
      );
      expect(seen).toEqual(c.exchanges.map((x) => ({ query: {}, ...x.request })));
      if (c.error) {
        expect((out as { e: unknown }).e).toBeInstanceOf(BivrothaError);
        expect((out as { e: unknown }).e).toMatchObject({
          status: c.error.status,
          code: c.error.code,
        });
      } else expect((out as { r: unknown }).r).toEqual(c.result);
    });
  }
});
