// Consent across a merge (EV-86): the shared `personConsent` conformance section.
import { describe, expect, it } from "vitest";
import section from "../testdata/conformance.d/ev-p39.json";
import { Bivrotha } from "./index.js";

describe("shared conformance suite: person-level consent", () => {
  for (const c of section.personConsent.cases) {
    it(c.name, async () => {
      const seen: { method?: string | undefined; path: string; query: Record<string, string> }[] =
        [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const out = await bv.consent.get(c.call.subject);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out.effective).toEqual(c.result);
    });
  }
});
