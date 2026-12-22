// The recommendLinks section of the one conformance file (RC-91): sdk/conformance.d/rc-p43.json.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha } from "./index.js";

interface Case {
  name: string;
  call: { body: Record<string, unknown> };
  request: unknown;
  response: { links: { expiresAt: string }; items: Array<Record<string, unknown>> };
  result: { expiresAt: string; items: Array<Record<string, unknown>> };
}

describe("shared conformance suite: recommendLinks", () => {
  const { cases } = (whole as unknown as { recommendLinks: { cases: Case[] } }).recommendLinks;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          // the wait the client allows goes along as timeoutMs (RC-79); the case is about the links
          body: (({ timeoutMs: _t, ...b }) => b)(JSON.parse(String(init?.body))),
        });
        return new Response(JSON.stringify(c.response));
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const r = await bv.recommend(c.call.body as never);
      expect({
        expiresAt: r.links?.expiresAt,
        items: r.items.map((i) => ({ id: i.id, clickUrl: i.clickUrl, imageUrl: i.imageUrl })),
      }).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }
});
