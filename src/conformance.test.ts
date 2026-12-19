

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

interface TraitOpsCase {
  name: string;
  call: {
    op: "traits" | "identify";
    subject: Record<string, string>;
    props: Record<string, unknown>;
    options: Record<string, unknown>;
  };
  path: string;
  body?: Record<string, unknown>;
  absent?: string[];
}

const traitOpsCases = (whole as unknown as { traitOperators: { cases: TraitOpsCase[] } })
  .traitOperators.cases;

describe("shared conformance suite: traitOperators", () => {
  for (const c of traitOpsCases) {
    it(c.name, async () => {
      const seen: { path: string; body: Record<string, unknown> }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({ path: new URL(String(u)).pathname, body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ accepted: 1 }), { status: 202 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
        remoteConfig: false,
      });
      const { op, subject, props, options } = c.call;
      if (op === "traits") await bv.traits(subject, props, options);
      else await bv.identify({ ...subject, traits: props }, options);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.path).toBe(c.path);
      if (c.body) expect(seen[0]?.body).toMatchObject(c.body);
      for (const k of c.absent ?? []) expect(seen[0]?.body).not.toHaveProperty(k);
    });
  }
});
