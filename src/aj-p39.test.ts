import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

// AJ-92, AJ-96, AJ-104: the analyticsCatalogue section of sdk/conformance.d/aj-p39.json.
const file = JSON.parse(
  readFileSync(new URL("../testdata/conformance.d/aj-p39.json", import.meta.url), "utf8"),
) as {
  analyticsCatalogue: {
    cases: {
      name: string;
      call: {
        op: string;
        route?: string;
        event?: string;
        q?: Record<string, never>;
        b?: { path: string };
        dimensions?: { path: string }[];
      };
      request: { method: string; path: string; query: Record<string, string>; body?: unknown };
    }[];
  };
};

for (const c of file.analyticsCatalogue.cases)
  it(c.name, async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    const { op, q, b, dimensions, event, route } = c.call;
    if (op === "analyticsDimensions.list") await a.analyticsDimensions.list();
    else if (op === "analyticsDimensions.set") await a.analyticsDimensions.set(dimensions ?? []);
    else if (op === "analyticsDimensions.backfill")
      await a.analyticsDimensions.backfill(b as never);
    else if (op === "analyticsEvents") await a.analyticsEvents(q as never);
    else if (op === "analyticsEventAttributes")
      await a.analyticsEventAttributes(String(event), q as never);
    else if (op === "analyticsRead") await a.analyticsRead(String(route), q as never);
    else throw new Error(`unmapped op ${op}`);
    const [url, init] = f.mock.calls[0] ?? [];
    const u = new URL(String(url));
    expect(init?.method).toBe(c.request.method);
    expect(u.pathname).toBe(`/api/v1${c.request.path}`);
    const { orgId, ...query } = Object.fromEntries(u.searchParams);
    expect(orgId).toBe("o1");
    expect(query).toEqual(c.request.query);
    if (c.request.body !== undefined)
      expect(JSON.parse(String(init?.body))).toEqual(c.request.body);
  });
