// Profile relations (IN-78): the shared `profileRelation` conformance section.
import { describe, expect, it } from "vitest";
import section from "../../conformance.d/in-p39.json";
import { Bivrotha } from "./index.js";

describe("shared conformance suite: profile relations", () => {
  for (const c of section.profileRelation.cases) {
    it(c.name, async () => {
      const seen: { method?: string; path: string; body: unknown }[] = [];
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
