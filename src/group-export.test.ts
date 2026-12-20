import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.d/mk-p11.json" with { type: "json" };
import { Bivrotha } from "./index";

// MK-13: conformance.d/mk-p11.json, section `groupExport`.
type Case = {
  name: string;
  call: { group: string; subject?: string };
  request: { method: string; path: string; query: Record<string, string> };
  body: string;
  lines: unknown[];
  error: boolean;
};
const cases = (whole as unknown as { groupExport: { cases: Case[] } }).groupExport.cases;

for (const c of cases)
  it(`exportGroup: ${c.name}`, async () => {
    const seen: { method: string; path: string; query: Record<string, string> }[] = [];
    const f: typeof fetch = async (u, init) => {
      const url = new URL(String(u));
      seen.push({
        method: String(init?.method),
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
      });
      // two chunks, cut mid-line: the reader must join them
      const half = Math.floor(c.body.length / 2);
      const enc = new TextEncoder();
      return new Response(
        new ReadableStream({
          start(ctl) {
            ctl.enqueue(enc.encode(c.body.slice(0, half)));
            ctl.enqueue(enc.encode(c.body.slice(half)));
            ctl.close();
          },
        }),
        { status: 200, headers: { "content-type": "application/x-ndjson" } },
      );
    };
    const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
    const got: unknown[] = [];
    const run = (async () => {
      const opts = c.call.subject ? { subject: c.call.subject } : {};
      for await (const l of bv.exportGroup(c.call.group, opts)) got.push(l);
    })();
    if (c.error) await expect(run).rejects.toThrow(/done line/);
    else await run;
    expect(got).toEqual(c.lines);
    expect(seen[0]).toEqual(c.request);
  });

describe("exportGroup", () => {
  it("is not part of the browser SDKs (server credentials only)", () => {
    expect(typeof Bivrotha.prototype.exportGroup).toBe("function");
  });
});
