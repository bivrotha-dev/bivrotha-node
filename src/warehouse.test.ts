import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin, type WarehousePreviewInput } from "./admin.js";
import { BivrothaError } from "./index.js";

interface Case {
  name: string;
  call: {
    op: string;
    id?: string;
    uses?: ("pull" | "export")[];
    body?: unknown;
    intervalMs?: number;
  };
  exchanges: {
    request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: { status: number; code: string };
}

describe("shared conformance suite: warehouse connection tests and model previews", () => {
  const cases = (whole as unknown as { warehouseChecks: { cases: Case[] } }).warehouseChecks.cases;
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
        return new Response(ex?.response == null ? null : JSON.stringify(ex.response), {
          status: ex?.status ?? 500,
        });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const { op, id, uses, body, intervalMs } = c.call;
      const run = () => {
        switch (op) {
          case "warehouse.testConnection":
            return admin.warehouse.testConnection(String(id), {
              ...(uses ? { uses } : {}),
              ...(intervalMs ? { intervalMs } : {}),
            });
          case "warehouse.testNewConnection":
            return admin.warehouse.testNewConnection(body as never, {
              intervalMs: intervalMs ?? 1,
            });
          case "warehouse.previewModel":
            return admin.warehouse.previewModel(body as WarehousePreviewInput, {
              ...(intervalMs ? { intervalMs } : {}),
            });
          default:
            throw new Error(`unknown op ${op}`);
        }
      };
      const out = await run().then(
        (r) => ({ r }),
        (e: unknown) => ({ e }),
      );
      expect(seen).toEqual(c.exchanges.map((x) => ({ query: {}, ...x.request })));
      if (c.error) {
        const e = (out as { e: unknown }).e;
        expect(e).toBeInstanceOf(BivrothaError);
        expect(e).toMatchObject(c.error);
      } else {
        expect((out as { r: unknown }).r).toEqual(c.result);
      }
    });
  }
});

it("a check that never finishes rejects with check_wait_timeout", async () => {
  const f: typeof fetch = async (_u, init) =>
    init?.method === "POST"
      ? new Response(JSON.stringify({ checkId: "c1", status: "running" }), { status: 202 })
      : new Response(JSON.stringify({ checkId: "c1", kind: "model_preview", status: "running" }));
  const a = new Admin({ token: "t", fetch: f });
  await expect(
    a.warehouse.previewModel({ modelId: "m1" }, { intervalMs: 0 }),
  ).rejects.toMatchObject({ code: "check_wait_timeout", status: 0 });
});
