// Clean-room runs (IN-90): the shared `collaborationRuns` conformance section.
import { describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface RunCase {
  name: string;
  call: { method: "run" | "dryRun" | "sandbox" };
  request: { method: string; path: string; query: Record<string, string> };
  answer: unknown;
  returns: unknown;
}

describe("shared conformance suite: collaboration runs", () => {
  for (const c of (whole as unknown as { collaborationRuns: { cases: RunCase[] } })
    .collaborationRuns.cases) {
    it(c.name, async () => {
      const f = vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify(c.answer), { status: 200 }),
      );
      const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
      const out = await a.collaborations[c.call.method]("c1");
      const url = new URL(String(f.mock.calls[0]?.[0]));
      expect({
        method: f.mock.calls[0]?.[1]?.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
      }).toEqual(c.request);
      expect(out).toEqual(c.returns);
    });
  }
});
