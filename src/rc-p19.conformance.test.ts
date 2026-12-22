// The recommendBatch section of the one conformance file (RC-48): sdk/conformance.d/rc-p19.json.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha } from "./index.js";

interface Case {
  name: string;
  call: { body: Record<string, unknown> };
  request: unknown;
  response: { personalized: boolean; results: Array<Record<string, unknown>> };
  result: { personalized: boolean; rails: Array<Record<string, unknown>> };
}

/** The neutral view the cases assert: item ids per rail plus the fields a rail may carry. */
export const view = (r: { personalized: boolean; results: Array<Record<string, unknown>> }) => ({
  personalized: r.personalized,
  rails: r.results.map((x) =>
    typeof x.error === "string"
      ? { error: x.error }
      : {
          ids: (x.items as Array<{ id: string }>).map((i) => i.id),
          ...(x.fallback === undefined ? {} : { fallback: x.fallback }),
          ...(x.toppedUp === undefined ? {} : { toppedUp: x.toppedUp }),
          ...(x.available === undefined ? {} : { available: x.available }),
        },
  ),
});

describe("shared conformance suite: recommendBatch", () => {
  const { cases } = (whole as unknown as { recommendBatch: { cases: Case[] } }).recommendBatch;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body)),
        });
        return new Response(JSON.stringify(c.response));
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const r = await bv.recommendBatch(c.call.body as never);
      expect(r).toEqual(c.response);
      expect(view(r as never)).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }
});
