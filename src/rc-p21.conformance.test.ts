// The recommendPages section of the one conformance file (RC-50): sdk/conformance.d/rc-p21.json.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha } from "./index.js";

interface Case {
  name: string;
  call: { body: Record<string, unknown> };
  requests: unknown[];
  responses: Array<Record<string, unknown>>;
  result: { pages: Array<Record<string, unknown>> };
}

describe("shared conformance suite: recommendPages", () => {
  const { cases } = (whole as unknown as { recommendPages: { cases: Case[] } }).recommendPages;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      let n = 0;
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          // the wait the client allows goes along as timeoutMs (RC-79); the case is about the paging
          body: (({ timeoutMs: _t, ...b }) => b)(JSON.parse(String(init?.body))),
        });
        return new Response(JSON.stringify(c.responses[n++]));
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const pages: Array<Record<string, unknown>> = [];
      for await (const p of bv.recommendPages(c.call.body as never)) {
        pages.push({
          ids: p.items.map((i) => i.id),
          ...(p.nextCursor === undefined ? {} : { nextCursor: p.nextCursor }),
          strategies: p.items.map((i) => i.strategy),
        });
      }
      expect(pages).toEqual(c.result.pages);
      expect(seen).toEqual(c.requests);
    });
  }
});
