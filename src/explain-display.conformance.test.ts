// MK-98: display explanations (sdk/conformance.d/f-p46.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

const defined = <T>(v: T | null | undefined): T => v as T;

interface Case {
  name: string;
  call: { subject: string; opts: Json };
  expect?: { method: string; path: string; query?: Record<string, string>; queryAbsent?: string[] };
  error?: string;
}

describe("shared conformance suite: display explanations", () => {
  for (const c of (whole as unknown as { explainDisplay: { cases: Case[] } }).explainDisplay
    .cases) {
    it(c.name, async () => {
      const seen: URL[] = [];
      const methods: string[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push(new URL(String(u)));
        methods.push(String(init?.method));
        return new Response("{}", { status: 200 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["personalization"] as Purpose[],
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      if (c.error) {
        await expect(bv.profile(c.call.subject, c.call.opts)).rejects.toThrow(c.error);
        expect(seen).toHaveLength(0);
        return;
      }
      await bv.profile(c.call.subject, c.call.opts);
      expect(seen).toHaveLength(1);
      const e = defined(c.expect);
      expect(methods[0]).toBe(e.method);
      expect(defined(seen[0]).pathname).toBe(e.path);
      for (const [q, v] of Object.entries(e.query ?? {}))
        expect(defined(seen[0]).searchParams.get(q)).toBe(v);
      for (const q of e.queryAbsent ?? []) expect(defined(seen[0]).searchParams.has(q)).toBe(false);
    });
  }
});
