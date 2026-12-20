import { describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const admin = (f: typeof fetch) =>
  new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });

it("eventDeletions and trash map to the routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = admin(f);
  await a.eventDeletions.list({ limit: 5 });
  await a.eventDeletions.restore("d1", { dryRun: true });
  await a.eventDeletions.restore("d1");
  await a.trash.list({ kind: "audiences" });
  await a.trash.get("t/1");
  await a.trash.clear("t1");
  expect(f.mock.calls.map((c) => `${c[1]?.method} ${String(c[0])}`)).toEqual([
    "GET https://app/api/v1/events/deletions?orgId=o1&limit=5",
    "POST https://app/api/v1/events/restore?orgId=o1",
    "POST https://app/api/v1/events/restore?orgId=o1",
    "GET https://app/api/v1/trash?orgId=o1&kind=audiences",
    "GET https://app/api/v1/trash/t%2F1?orgId=o1",
    "DELETE https://app/api/v1/trash/t1?orgId=o1",
  ]);
  const body = (i: number) => JSON.parse(String(f.mock.calls[i]?.[1]?.body));
  expect(body(1)).toEqual({ deletionId: "d1", dryRun: true });
  expect(body(2)).toEqual({ deletionId: "d1" });
});

interface RestoreCase {
  name: string;
  call: { op: string } & Record<string, unknown>;
  exchanges: {
    request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: { status: number; code: string };
}

describe("shared conformance suite: restore", () => {
  for (const c of (whole as unknown as { restore: { cases: RestoreCase[] } }).restore.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const answers = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const a = answers.shift();
        const query = Object.fromEntries(url.searchParams);
        delete query.orgId;
        seen.push({
          method: init?.method,
          path: url.pathname,
          ...(Object.keys(query).length ? { query } : {}),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(a?.response ?? {}), { status: a?.status ?? 200 });
      };
      const a = admin(f);
      const { op, ...args } = c.call;
      const run = () => {
        switch (op) {
          case "eventDeletions.list":
            return a.eventDeletions.list(args as { limit?: number });
          case "eventDeletions.restore":
            return a.eventDeletions.restore(String(args.deletionId), {
              ...(args.dryRun === undefined ? {} : { dryRun: Boolean(args.dryRun) }),
            });
          case "trash.list":
            return a.trash.list(args as { kind?: string });
          case "trash.get":
            return a.trash.get(String(args.id));
          case "trash.clear":
            return a.trash.clear(String(args.id));
          default:
            throw new Error(`unknown op ${op}`);
        }
      };
      if (c.error) await expect(run()).rejects.toMatchObject({ status: c.error.status });
      else expect(await run()).toEqual(c.result);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
    });
  }
});
