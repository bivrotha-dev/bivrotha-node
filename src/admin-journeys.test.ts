import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

it("journeys: the spelling is a query, and a definition and a status have one route each (AJ-32, AJ-33)", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.journeys.list({ case: "camel" });
  await a.journeys.get("j1", { case: "camel" });
  await a.journeys.schema({ case: "snake" });
  await a.journeys.publish("j1", { start: "a", reentrySecs: 60 });
  await a.journeys.setStatus("j1", "live");
  const calls = f.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`);
  expect(calls).toEqual([
    "GET https://app/api/v1/journeys?orgId=o1&case=camel",
    "GET https://app/api/v1/journeys/j1?orgId=o1&case=camel",
    "GET https://app/api/v1/journeys/schema?orgId=o1&case=snake",
    "POST https://app/api/v1/journeys/j1/publish?orgId=o1",
    "POST https://app/api/v1/journeys/j1/status?orgId=o1",
  ]);
  expect(JSON.parse(String(f.mock.calls[3]?.[1]?.body))).toEqual({
    definition: { start: "a", reentrySecs: 60 },
  });
});
