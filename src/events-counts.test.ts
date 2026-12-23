// events.counts (OP-66) against the shared conformance cases (sdk/conformance.d/op-p20.json), on a fake edge.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type EventCountsOptions } from "./index.js";

interface CountsCase {
  name: string;
  opts: EventCountsOptions;
  exchange: { request: unknown; status: number; response: unknown };
  result: unknown;
}

describe("shared conformance suite: event counts", () => {
  for (const c of (whole as unknown as { eventCounts: { cases: CountsCase[] } }).eventCounts
    .cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(c.exchange.response), { status: c.exchange.status });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const out = await bv.events.counts(c.opts);
      expect(seen).toEqual([c.exchange.request]);
      expect(out).toEqual(c.result);
    });
  }

  it("a Date window is sent as RFC 3339 and no option sends no query", async () => {
    const urls: string[] = [];
    const f: typeof fetch = async (u) => {
      urls.push(String(u));
      return new Response("{}", { status: 200 });
    };
    const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
    await bv.events.counts({ from: new Date("2026-12-19T10:00:00Z") });
    await bv.events.counts();
    expect(urls).toEqual([
      "https://e/v1/events/counts?from=2026-12-19T10%3A00%3A00.000Z",
      "https://e/v1/events/counts",
    ]);
  });
});
