// The statusHost section of the one conformance file: sdk/conformance.json, on a fake status host.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: "status.summary" | "status.incidents"; statusUrl: string } & Record<string, unknown>;
  request: { method: string; origin: string; path: string; query: Record<string, string> };
  absentHeaders: string[];
  response: unknown;
  result: unknown;
}

describe("shared conformance suite: status host", () => {
  for (const c of (whole as unknown as { statusHost: { cases: Case[] } }).statusHost.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const headers: Headers[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          origin: url.origin,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        headers.push(new Headers(init?.headers));
        return new Response(JSON.stringify(c.response), { status: 200 });
      };
      // the client has a token and an org: neither may reach the status host
      const admin = new Admin({
        baseUrl: "https://app",
        token: "t",
        orgId: "o1",
        fetch: f,
        statusUrl: c.call.statusUrl,
      });
      const { op, statusUrl: _statusUrl, ...a } = c.call;
      const out =
        op === "status.summary"
          ? await admin.status.summary()
          : await admin.status.incidents(a as never);
      expect(seen).toEqual([c.request]);
      for (const h of c.absentHeaders) expect(headers[0]?.get(h)).toBeNull();
      expect(out).toEqual(c.result);
    });
  }
});
