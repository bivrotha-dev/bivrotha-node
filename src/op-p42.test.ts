import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

// OP-12: the `environment` option picks the environment data space of every management call.
const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

it("sends environment next to orgId on every call, and a call's own query wins", async () => {
  const f = vi.fn<typeof fetch>(async () => ok([]));
  const a = new Admin({
    token: "t",
    orgId: "o1",
    environment: "dev",
    fetch: f,
    baseUrl: "https://app",
  });
  await a.properties.list();
  await a.request("GET", "/profiles", { query: { environment: "staging" } });
  expect(String(f.mock.calls[0]?.[0])).toBe(
    "https://app/api/v1/properties?orgId=o1&environment=dev",
  );
  expect(String(f.mock.calls[1]?.[0])).toBe(
    "https://app/api/v1/profiles?orgId=o1&environment=staging",
  );
});

it("sends no environment without the option (production)", async () => {
  const f = vi.fn<typeof fetch>(async () => ok([]));
  await new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" }).properties.list();
  expect(String(f.mock.calls[0]?.[0])).toBe("https://app/api/v1/properties?orgId=o1");
});

it("switches environment isolation on through the org update", async () => {
  const f = vi.fn<typeof fetch>(async () =>
    ok({ id: "o1", environmentIsolation: true, spaces: [] }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  const org = await a.orgs.update({ environmentIsolation: true });
  expect(org.environmentIsolation).toBe(true);
  expect(f.mock.calls[0]?.[1]?.method).toBe("PATCH");
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({ environmentIsolation: true });
});
