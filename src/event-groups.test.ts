// EV-91: the groups an event is about (sdk/conformance.d/ev-p41.json), against a fake edge.
import { describe, expect, it } from "vitest";
import cases from "../testdata/conformance.d/ev-p41.json";
import { Bivrotha, type Purpose } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

const defined = <T>(v: T | null | undefined): T => v as T;

describe("shared conformance suite: event groups", () => {
  for (const c of cases.eventGroups.cases) {
    it(c.name, async () => {
      const seen: { method: string; path: string; body: Json }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: String(init?.method),
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body ?? "null")),
        });
        return new Response("{}", { status: 200 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"] as Purpose[],
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
        flushAt: 1,
      });
      await bv.track(c.call.event, {}, c.call.subject, c.call.opts);
      await bv.flush();
      expect(seen).toHaveLength(1);
      const s = defined(seen[0]);
      expect(s.method).toBe(c.expect.method);
      expect(s.path).toBe(c.expect.path);
      const body = s.body.events?.[0] ?? s.body;
      if ("body" in c.expect) expect(body).toMatchObject(c.expect.body);
      for (const a of "bodyAbsent" in c.expect ? c.expect.bodyAbsent : [])
        expect(body).not.toHaveProperty(a);
    });
  }
});
