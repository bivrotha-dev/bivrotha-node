// CS-7: the consent block of a receipt and of a fate reaches the caller (sdk/conformance.d/cs-p3.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

interface Case {
  name: string;
  call: Json;
  response: unknown;
  expect: { method: string; path: string; query?: Record<string, string> };
  result: unknown;
}

describe("shared conformance suite: receipt consent", () => {
  for (const c of (whole as unknown as { receiptConsent: { cases: Case[] } }).receiptConsent
    .cases) {
    it(c.name, async () => {
      const seen: { method: string; url: URL }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({ method: String(init?.method ?? "GET"), url: new URL(String(u)) });
        return Response.json(c.response, { status: 200 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"] as Purpose[],
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      const k = c.call;
      const out =
        k.op === "events.dryRun"
          ? await bv.events.dryRun(k.event, {}, k.subject)
          : await bv.events.get(k.id);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.method).toBe(c.expect.method);
      expect(seen[0]?.url.pathname).toBe(c.expect.path);
      for (const [q, v] of Object.entries(c.expect.query ?? {}))
        expect(seen[0]?.url.searchParams.get(q)).toBe(v);
      expect(out).toMatchObject(c.result as Record<string, unknown>);
    });
  }
});
