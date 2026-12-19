import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const run = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "i1",
  status,
  ...extra,
});
const admin = (f: typeof fetch) =>
  new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });

it("accountImport.create, list, get and cancel map to the routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = admin(f);
  await a.accountImport.create({ connectionId: "c1", prefix: "bk/e1", mode: { scope: "config" } });
  await a.accountImport.list({ limit: 5 });
  await a.accountImport.get("x/1");
  await a.accountImport.cancel("i1");
  expect(f.mock.calls.map((c) => `${c[1]?.method} ${String(c[0])}`)).toEqual([
    "POST https://app/api/v1/account/imports?orgId=o1",
    "GET https://app/api/v1/account/imports?orgId=o1&limit=5",
    "GET https://app/api/v1/account/imports/x%2F1?orgId=o1",
    "DELETE https://app/api/v1/account/imports/i1?orgId=o1",
  ]);
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
    connectionId: "c1",
    prefix: "bk/e1",
    mode: { scope: "config" },
  });
});

it("accountImport.wait polls until the import has ended and times out otherwise", async () => {
  const answers = [run("queued"), run("running"), run("done", { counts: { segments: 3 } })];
  const f = vi.fn<typeof fetch>(async () => ok(answers.shift()));
  const x = await admin(f).accountImport.wait("i1", { intervalMs: 1 });
  expect(x).toMatchObject({ status: "done", counts: { segments: 3 } });
  expect(f).toHaveBeenCalledTimes(3);
  const slow = vi.fn<typeof fetch>(async () => ok(run("running")));
  await expect(
    admin(slow).accountImport.wait("i1", { timeoutMs: 5, intervalMs: 1 }),
  ).rejects.toMatchObject({ status: 0, code: "job_wait_timeout" });
});

it("a refused import raises the typed error", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ error: "org_not_empty" }, 409));
  await expect(
    admin(f).accountImport.create({ manifestUrl: "https://x/manifest.json" }),
  ).rejects.toMatchObject({ status: 409 });
});
