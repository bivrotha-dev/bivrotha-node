import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
const seen = (f: ReturnType<typeof vi.fn<typeof fetch>>) =>
  f.mock.calls.map((c) => `${(c[1] as RequestInit).method} ${String(c[0])}`);
const auth = (f: ReturnType<typeof vi.fn<typeof fetch>>, i: number) =>
  new Headers((f.mock.calls[i]?.[1] as RequestInit | undefined)?.headers).get("authorization") ??
  undefined;

it("reads the public status from the status host without the token or the org", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({
    token: "secret",
    orgId: "o1",
    fetch: f,
    baseUrl: "https://app",
    statusUrl: "https://status.test/",
  });
  await a.status.summary();
  await a.status.incidents({ days: 7, kind: "maintenance" });
  await a.status.maintenance();
  await a.status.probes({ component: "lookup" });
  await a.status.sloHistory("s1", 3);
  expect(seen(f)).toEqual([
    "GET https://status.test/api/v1/status",
    "GET https://status.test/api/v1/status/incidents?days=7&kind=maintenance",
    "GET https://status.test/api/v1/status/maintenance",
    "GET https://status.test/api/v1/status/probes?component=lookup",
    "GET https://status.test/api/v1/status/slos/s1/history?months=3",
  ]);
  for (let i = 0; i < 5; i++) expect(auth(f, i)).toBeUndefined();
});

it("asks the API host, with the usual call, when no status host is set; per-org reads never leave it", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({
    token: "secret",
    orgId: "o1",
    fetch: f,
    baseUrl: "https://app",
    statusUrl: "https://status.test",
  });
  const b = new Admin({ token: "secret", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await b.status.summary();
  await a.status.incidentImpact("i1");
  expect(seen(f)).toEqual([
    "GET https://app/api/v1/status?orgId=o1",
    "GET https://app/api/v1/status/incidents/i1/impact?orgId=o1",
  ]);
  expect(auth(f, 0)).toBe("Bearer secret");
  expect(auth(f, 1)).toBe("Bearer secret");
});

it("reads BIVROTHA_STATUS_URL", async () => {
  vi.stubEnv("BIVROTHA_STATUS_URL", "https://env-status.test");
  const f = vi.fn<typeof fetch>(async () => ok({}));
  await new Admin({ token: "t", fetch: f }).status.summary();
  vi.unstubAllEnvs();
  expect(seen(f)).toEqual(["GET https://env-status.test/api/v1/status"]);
});
