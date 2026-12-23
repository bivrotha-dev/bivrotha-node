import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

// AJ-109: the analyticsExplain section of sdk/conformance.d/aj-p43.json.
const file = JSON.parse(
  readFileSync(new URL("../testdata/conformance.d/aj-p43.json", import.meta.url), "utf8"),
) as {
  analyticsExplain: {
    cases: {
      name: string;
      call: { op: string; b?: unknown; description?: string; id?: string; approve?: boolean };
      request: { method: string; path: string; query: Record<string, string>; body?: unknown };
    }[];
  };
};

for (const c of file.analyticsExplain.cases)
  it(c.name, async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    const { op, b, description, id, approve } = c.call;
    if (op === "analyticsExplain") await a.analyticsExplain(b as never);
    else if (op === "assistantDrafts.draftReport")
      await a.assistantDrafts.draftReport(String(description));
    else if (op === "assistantDrafts.decide")
      await a.assistantDrafts.decide(String(id), { approve: Boolean(approve) });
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
