import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const admin = (f: typeof fetch) =>
  new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });

it("pulls map to the source routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = admin(f);
  await a.pulls.create({
    propertyId: "p1",
    kind: "vendor_api",
    connector: "acme",
    name: "s",
    scheduleMinutes: 60,
    since: "2026-12-01T00:00:00.000Z",
    secret: "rk_live_x",
  });
  await a.pulls.list();
  await a.pulls.get("x/1");
  await a.pulls.update("p1", { enabled: false });
  await a.pulls.run("p1");
  await a.pulls.runs("p1", { limit: 5 });
  await a.pulls.delete("p1");
  expect(f.mock.calls.map((c) => `${c[1]?.method} ${String(c[0])}`)).toEqual([
    "POST https://app/api/v1/sources/pulls?orgId=o1",
    "GET https://app/api/v1/sources/pulls?orgId=o1",
    "GET https://app/api/v1/sources/pulls/x%2F1?orgId=o1",
    "PATCH https://app/api/v1/sources/pulls/p1?orgId=o1",
    "POST https://app/api/v1/sources/pulls/p1/run?orgId=o1",
    "GET https://app/api/v1/sources/pulls/p1/runs?orgId=o1&limit=5",
    "DELETE https://app/api/v1/sources/pulls/p1?orgId=o1",
  ]);
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toMatchObject({
    kind: "vendor_api",
    secret: "rk_live_x",
  });
});

it("a refused key raises the typed error", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ error: "restricted_key_required" }, 422));
  await expect(
    admin(f).pulls.create({
      propertyId: "p1",
      kind: "vendor_api",
      connector: "acme",
      name: "s",
      scheduleMinutes: 60,
      secret: "sk_live_x",
    }),
  ).rejects.toMatchObject({ status: 422 });
});
