import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

// MK-35, MK-55: the analyticsUnits section of sdk/conformance.d/mk-p23.json.
const file = JSON.parse(
  readFileSync(new URL("../testdata/conformance.d/mk-p23.json", import.meta.url), "utf8"),
) as {
  analyticsUnits: {
    cases: {
      name: string;
      call: { op: string; b?: Record<string, unknown> };
      request: { method: string; path: string; query: Record<string, string>; body?: unknown };
    }[];
  };
};

for (const c of file.analyticsUnits.cases)
  it(c.name, async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    const { op, b } = c.call;
    if (op === "analyticsSearchGaps") await a.analyticsSearchGaps(b as never);
    else if (op === "analyticsCompareGroups") await a.analyticsCompareGroups(b as never);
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
