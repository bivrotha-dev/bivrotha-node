// CS-3, CS-4: location and GPC on events, consent.set and reads (sdk/conformance.d/cs-p2.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

const defined = <T>(v: T | null | undefined): T => v as T;

interface Case {
  name: string;
  call: Json;
  expect: {
    method: string;
    path: string;
    body?: Record<string, unknown>;
    bodyAbsent?: string[];
    context?: Record<string, unknown>;
    contextAbsent?: string[];
    query?: Record<string, string>;
  };
}

describe("shared conformance suite: region and GPC", () => {
  for (const c of (whole as unknown as { regionGpc: { cases: Case[] } }).regionGpc.cases) {
    it(c.name, async () => {
      const seen: { method: string; url: URL; body: Json }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: String(init?.method),
          url: new URL(String(u)),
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
      const k = c.call;
      switch (k.op) {
        case "track":
          await bv.track(k.event, {}, k.subject, { context: k.context });
          await bv.flush();
          break;
        case "consent.set":
          await bv.consent.set(k.subject, k.purposes, k.opts);
          break;
        case "features":
          await bv.features(k.subject, k.patterns, k.opts);
          break;
        case "segments.isMember":
          await bv.segments.isMember(k.segment, k.subject, k.where);
          break;
        case "recommend":
          await bv.recommend(k.request);
          break;
        default:
          throw new Error(`unknown op ${k.op}`);
      }
      expect(seen).toHaveLength(1);
      const s = defined(seen[0]);
      const e = c.expect;
      expect(s.method).toBe(e.method);
      expect(s.url.pathname).toBe(e.path);
      const body = k.op === "track" ? (s.body.events?.[0] ?? s.body) : s.body;
      if (e.body) expect(body).toMatchObject(e.body);
      for (const a of e.bodyAbsent ?? []) expect(body).not.toHaveProperty(a);
      if (e.context) expect(body.context).toMatchObject(e.context);
      for (const a of e.contextAbsent ?? []) expect(body.context ?? {}).not.toHaveProperty(a);
      for (const [q, v] of Object.entries(e.query ?? {})) expect(s.url.searchParams.get(q)).toBe(v);
    });
  }
});
