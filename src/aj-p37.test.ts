import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

// AJ-89 to AJ-97: the analyticsZone section of sdk/conformance.d/aj-p37.json.
const file = JSON.parse(
  readFileSync(new URL("../testdata/conformance.d/aj-p37.json", import.meta.url), "utf8"),
) as {
  analyticsZone: {
    cases: {
      name: string;
      call: {
        op: string;
        route?: string;
        q?: Record<string, string>;
        change?: number | Record<string, string>;
      };
      request: { method: string; path: string; query: Record<string, string>; body?: unknown };
    }[];
  };
};

for (const c of file.analyticsZone.cases)
  it(c.name, async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    if (c.call.op === "analyticsSettings.set")
      await a.analyticsSettings.set(c.call.change as never);
    else if (c.call.op === "analyticsRead") await a.analyticsRead(String(c.call.route), c.call.q);
    else throw new Error(`unmapped op ${c.call.op}`);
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
