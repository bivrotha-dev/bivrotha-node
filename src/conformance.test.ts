

interface TestLaneCase {
  name: string;
  exchange: {
    request: { method: string; path: string; query: Record<string, string> };
    status: number;
    response: unknown;
  };
  result: unknown;
}

// DX-93: testData.clear sends one DELETE /v1/test-data and returns the counts.
describe("shared conformance suite: test lane (DX-93)", () => {
  for (const c of (whole as unknown as { testLane: { cases: TestLaneCase[] } }).testLane.cases) {
    it(c.name, async () => {
      const seen: { method?: string; path: string; query: Record<string, string> }[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(c.exchange.response), { status: c.exchange.status });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
        remoteConfig: false,
      });
      const out = await bv.testData.clear();
      expect(seen).toEqual([c.exchange.request]);
      expect(out).toEqual(c.result);
    });
  }
});
