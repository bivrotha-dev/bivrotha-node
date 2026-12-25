import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

it("versions and audit.revert map to the history routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.versions.list("schemas", "p1/checkout", { limit: 5 });
  await a.versions.get("schemas", "p1/checkout", 3, { diff: 2 });
  await a.versions.revert("destinations", "d1", 1, {
    approval: "ap-1",
    confirmEnvironment: "prod",
  });
  await a.audit.revert(12);
  const urls = f.mock.calls.map((c) => String(c[0]));
  expect(urls).toEqual([
    "https://app/api/v1/versions/schemas/p1%2Fcheckout?orgId=o1&limit=5",
    "https://app/api/v1/versions/schemas/p1%2Fcheckout/3?orgId=o1&diff=2",
    "https://app/api/v1/versions/destinations/d1/1/revert?orgId=o1",
    "https://app/api/v1/audit/12/revert?orgId=o1",
  ]);
  const h = new Headers(f.mock.calls[2]?.[1]?.headers);
  expect(f.mock.calls[2]?.[1]?.method).toBe("POST");
  expect([h.get("x-config-approval"), h.get("x-confirm-environment")]).toEqual(["ap-1", "prod"]);
  expect(new Headers(f.mock.calls[3]?.[1]?.headers).get("x-config-approval")).toBeNull();
});
