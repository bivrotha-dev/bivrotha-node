import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const run = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "x1",
  status,
  ...extra,
});
const admin = (f: typeof fetch) =>
  new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });

it("accountExport.schema, create, list, get and cancel map to the routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = admin(f);
  await a.accountExport.schema({ scope: "config", tables: ["properties", "segments"] });
  await a.accountExport.create({ scope: "data", since: "2026-12-01T00:00:00Z" });
  await a.accountExport.list({ limit: 5 });
  await a.accountExport.get("x/1");
  await a.accountExport.cancel("x1");
  const calls = f.mock.calls.map((c) => `${c[1]?.method} ${String(c[0])}`);
  expect(calls).toEqual([
    "GET https://app/api/v1/account/export/schema?orgId=o1&scope=config&tables=properties%2Csegments",
    "POST https://app/api/v1/account/exports?orgId=o1",
    "GET https://app/api/v1/account/exports?orgId=o1&limit=5",
    "GET https://app/api/v1/account/exports/x%2F1?orgId=o1",
    "DELETE https://app/api/v1/account/exports/x1?orgId=o1",
  ]);
  expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({
    scope: "data",
    since: "2026-12-01T00:00:00Z",
  });
});

it("accountExport.wait polls until the export has ended, and times out while it runs", async () => {
  const answers = [run("queued"), run("running"), run("done", { parts: [] })];
  const f = vi.fn<typeof fetch>(async () => ok(answers.shift()));
  expect(await admin(f).accountExport.wait("x1", { intervalMs: 1 })).toMatchObject({
    status: "done",
  });
  expect(f).toHaveBeenCalledTimes(3);
  const slow = vi.fn<typeof fetch>(async () => ok(run("running")));
  await expect(
    admin(slow).accountExport.wait("x1", { timeoutMs: 5, intervalMs: 1 }),
  ).rejects.toMatchObject({ code: "job_wait_timeout", status: 0 });
});

it("accountExport.stream returns the NDJSON response with the filters in the query", async () => {
  const f = vi.fn<typeof fetch>(async () => new Response('{"done":true,"counts":{}}\n'));
  const res = await admin(f).accountExport.stream({
    scope: "data",
    tables: ["events"],
    gzip: true,
    consent: "current",
  });
  const u = new URL(String(f.mock.calls[0]?.[0]));
  expect(u.pathname).toBe("/api/v1/account/export");
  expect(Object.fromEntries(u.searchParams)).toEqual({
    orgId: "o1",
    scope: "data",
    tables: "events",
    consent: "current",
    gzip: "1",
  });
  expect(await res.text()).toContain('"done":true');
  const denied = vi.fn<typeof fetch>(async () => new Response("no", { status: 403 }));
  await expect(admin(denied).accountExport.stream()).rejects.toMatchObject({ status: 403 });
});
