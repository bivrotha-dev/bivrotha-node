import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  sdks: string[];
  /** Answers in order: [status, JSON body]. */
  responses: [number, unknown][];
  call: "pages" | "wait" | "share";
  args?: Record<string, unknown>;
  /** The requests the SDK must make: method, path (no query) and the query it sent. */
  requests: { method: string; path: string; query?: Record<string, string>; body?: unknown }[];
  expect: unknown;
}
const cases = (whole as unknown as { analyticsJobs: { cases: Case[] } }).analyticsJobs.cases.filter(
  (c) => c.sdks.includes("node"),
);

const admin = (seen: { method: string; url: URL; body: unknown }[], answers: [number, unknown][]) =>
  new Admin({
    baseUrl: "https://app.test",
    token: "t",
    orgId: "11111111-2222-4333-8444-555555555555",
    fetch: (async (u: string, init?: RequestInit) => {
      seen.push({
        method: String(init?.method ?? "GET"),
        url: new URL(String(u)),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const [status, body] = answers.shift() ?? [200, {}];
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch,
  } as never);

describe("analytics jobs, pages and share options (AJ-102, AJ-105)", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const seen: { method: string; url: URL; body: unknown }[] = [];
      const a = admin(seen, [...c.responses]);
      let got: unknown;
      if (c.call === "pages") {
        const all: unknown[][] = [];
        for await (const rows of a.analyticsQuery.pages(c.args?.body as Record<string, unknown>))
          all.push(rows);
        got = all;
      } else if (c.call === "wait") {
        const j = await a.analyticsJobs.wait(String(c.args?.id), { sleep: async () => {} });
        got = { status: j.status, resultUrl: j.resultUrl };
      } else {
        await a.shares.create("report", String(c.args?.id), c.args?.options as never);
        got = null;
      }
      expect(
        seen.map((r) => ({ method: r.method, path: r.url.pathname.replace("/api/v1", "") })),
      ).toEqual(c.requests.map((r) => ({ method: r.method, path: r.path })));
      c.requests.forEach((r, i) => {
        for (const [k, v] of Object.entries(r.query ?? {}))
          expect(seen[i]?.url.searchParams.get(k)).toBe(v);
        if (r.body !== undefined) expect(seen[i]?.body).toEqual(r.body);
      });
      expect(got).toEqual(c.expect);
    });
  }
  it("is declared for the node SDK", () => expect(cases.length).toBeGreaterThan(0));
});
