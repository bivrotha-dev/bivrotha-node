// Profile relations (IN-78) and the signed envelope (IN-Q11): the shared `profileRelation` and `signedEnvelope` conformance sections.
import { describe, expect, it } from "vitest";
import section from "../testdata/conformance.d/in-p39.json";
import { type SignedEnvelope, sendEnvelopes } from "./envelopes.js";
import { Bivrotha } from "./index.js";

describe("shared conformance suite: profile relations", () => {
  for (const c of section.profileRelation.cases) {
    it(c.name, async () => {
      const seen: { method?: string | undefined; path: string; body: unknown }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });
        return new Response(JSON.stringify({ created: true }), { status: 200 });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const call = c.call as {
        subject: string;
        name: string;
        target: string;
        opts?: { source?: string; expiresAt?: string };
      };
      const run = () => bv.relations.set(call.subject, call.name, call.target, call.opts);
      if ("throws" in c) {
        expect(run).toThrow(TypeError);
        expect(seen).toEqual([]);
        return;
      }
      expect(await run()).toEqual({ created: true });
      expect(seen).toEqual([{ method: "PUT", path: c.path, body: c.body }]);
    });
  }
});

describe("shared conformance suite: signed envelope", () => {
  for (const c of section.signedEnvelope.cases) {
    it(c.name, async () => {
      let sent: unknown;
      const f = (async (_u: string, init: RequestInit) => {
        sent = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ accepted: 1 }), { status: 202 });
      }) as unknown as typeof fetch;
      await sendEnvelopes("https://e/in", "whsec", [c.envelope as SignedEnvelope], { fetch: f });
      expect(sent).toEqual(c.body);
    });
  }
});
