// EV-96: the importRuns section of sdk/conformance.json. The management calls run in Admin, the two
// edge calls in the server client, each on a fake fetch that answers the case's exchanges in order.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";
import { Bivrotha } from "./index.js";

interface Case {
  name: string;
  call: {
    op: string;
    id?: string;
    body?: Record<string, unknown>;
    offset?: number;
    format?: string;
  };
  exchanges: {
    request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: { status: number; code: string };
}
const cases = (whole as unknown as { importRuns: { cases: Case[] } }).importRuns.cases;

describe("shared conformance suite: importRuns", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const queue = [...c.exchanges];
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        const text = init?.body === undefined ? undefined : String(init.body);
        const isEdge = c.call.op === "imports.sendRows";
        seen.push({
          method: init?.method,
          path: url.pathname,
          ...(url.search ? { query: Object.fromEntries(url.searchParams) } : {}),
          ...(text === undefined ? {} : { body: isEdge ? text : JSON.parse(text) }),
        });
        const r = ex?.response;
        return new Response(typeof r === "string" ? r : JSON.stringify(r ?? {}), {
          status: ex?.status ?? 500,
        });
      };
      const { op, id = "", body, offset, format } = c.call;
      const run = async (): Promise<unknown> => {
        if (op === "imports.sendRows" || op === "imports.complete") {
          const b = new Bivrotha({
            apiKey: "bvk_x",
            propertyId: "p1",
            baseUrl: "https://edge",
            fetch: f,
            retry: { maxRetries: 0 },
          });
          return op === "imports.complete"
            ? b.imports.complete(id)
            : b.imports.sendRows(id, body as unknown as string, {
                ...(offset === undefined ? {} : { offset }),
                ...(format ? { format: format as "ndjson" | "csv" } : {}),
              });
        }
        const a = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
        const m = a.api.imports;
        if (op === "imports.create") return m.create({ body: body as never });
        if (op === "imports.get") return m.get({ path: { id } });
        if (op === "imports.cancel") return m.cancel({ path: { id } });
        if (op === "imports.resume") return m.resume({ path: { id } });
        return m.rejected({ path: { id } });
      };
      if (c.error) {
        const e = (await run().catch((x: unknown) => x)) as { status?: number; code?: string };
        expect({ status: e.status, code: e.code }).toEqual(c.error);
      } else {
        expect(await run()).toEqual(c.result);
      }
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
    });
  }
});
