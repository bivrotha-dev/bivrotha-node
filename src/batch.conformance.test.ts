// The batch section of the one conformance file (DX-88): sdk/conformance.json, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin, type BatchItem } from "./admin.js";
import { BivrothaError } from "./errors.js";

interface Case {
  name: string;
  call: {
    requests: BatchItem[];
    atomic?: boolean;
    dryRun?: boolean;
    stopOnError?: boolean;
  };
  exchanges: { request: Record<string, unknown>; status: number; response: unknown }[];
  result?: unknown;
  error?: Record<string, unknown>;
}

describe("shared conformance suite: batch", () => {
  const cases = (whole as unknown as { batch: { cases: Case[] } }).batch.cases;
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
        return new Response(ex?.response == null ? null : JSON.stringify(ex.response), {
          status: ex?.status ?? 500,
        });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const { op: _op, requests, ...flags } = c.call as typeof c.call & { op?: string };
      const out = await admin.batch(requests, flags).then(
        (r) => ({ r }),
        (e: unknown) => ({ e }),
      );
      expect(seen).toEqual(c.exchanges.map((x) => ({ query: {}, ...x.request })));
      if (c.error) {
        expect((out as { e: unknown }).e).toBeInstanceOf(BivrothaError);
        expect((out as { e: unknown }).e).toMatchObject(c.error);
      } else expect((out as { r: unknown }).r).toEqual(c.result);
    });
  }
});
