import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";
import { BivrothaError } from "./index.js";

// IN-55: the warehouseExportBackfill section of sdk/conformance.json, on a fake management API.
interface Case {
  name: string;
  call: { op: string; id: string; body?: object };
  exchanges: {
    request: { method: string; path: string; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: { status: number; code: string };
}
const cases = (whole as unknown as { warehouseExportBackfill: { cases: Case[] } })
  .warehouseExportBackfill.cases;

describe("shared conformance suite: warehouse export backfill and reset", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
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
      const w = new Admin({ baseUrl: "https://app", token: "t", fetch: f }).api.warehouse;
      const args = {
        path: { id: c.call.id },
        ...(c.call.body ? { body: c.call.body } : {}),
      } as never;
      const run = () => {
        switch (c.call.op) {
          case "warehouse.backfillExport":
            return w.backfillExport(args);
          case "warehouse.exportBackfills":
            return w.exportBackfills(args);
          case "warehouse.resetExport":
            return w.resetExport(args);
          case "warehouse.updateExports":
            return w.updateExports(args);
          default:
            throw new Error(`unknown op ${c.call.op}`);
        }
      };
      const out = await run().then(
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
