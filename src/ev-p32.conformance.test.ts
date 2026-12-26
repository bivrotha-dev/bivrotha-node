// EV-75, EV-76: trait scope, bulk trait writes and the property read (sdk/conformance.d/ev-p32.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

interface Case {
  name: string;
  call: Json;
  path?: string;
  body?: Record<string, unknown>;
  absent?: string[];
  chunks?: number[];
  firstRow?: Record<string, unknown>;
  query?: Record<string, string>;
  queryAbsent?: string[];
  error?: string;
}

describe("shared conformance suite: trait scope and bulk traits", () => {
  const section = (whole as unknown as { traitScopeBatch: { cases: Case[] } }).traitScopeBatch;
  for (const c of section.cases) {
    it(c.name, async () => {
      const seen: {
        url: URL;
        method: string;
        body?: { traits: unknown[] } & Record<string, unknown>;
      }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          url: new URL(String(u)),
          method: String(init?.method),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify({ accepted: 1 }), { status: 202 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        propertyId: "p1",
        consent: ["analytics", "personalization"] as Purpose[],
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      const { op } = c.call;
      const run = async () => {
        if (op === "traits") await bv.traits(c.call.subject, c.call.props, c.call.options);
        else if (op === "identify")
          await bv.identify({ ...c.call.subject, traits: c.call.props }, c.call.options);
        else if (op === "traitsBatch") {
          const rows = Array.from({ length: c.call.count }, (_, i) =>
            JSON.parse(JSON.stringify(c.call.row).replaceAll("{i}", String(i))),
          );
          await bv.traitsBatch(rows);
        } else await bv.profile(c.call.subject, c.call.opts);
      };
      if (c.error) {
        await expect(run()).rejects.toThrow(c.error);
        expect(seen).toHaveLength(0);
        return;
      }
      await run();
      if (op === "traits" || op === "identify") {
        expect(seen).toHaveLength(1);
        expect(seen[0]?.url.pathname).toBe(c.path);
        if (c.body) expect(seen[0]?.body).toMatchObject(c.body);
        for (const k of c.absent ?? []) expect(seen[0]?.body).not.toHaveProperty(k);
      } else if (op === "traitsBatch") {
        expect(seen.map((s) => s.body?.traits.length)).toEqual(c.chunks);
        expect(seen[0]?.url.pathname).toBe("/v1/traits/batch");
        expect(seen[0]?.method).toBe("POST");
        expect(seen[0]?.body?.traits[0]).toEqual(c.firstRow);
      } else {
        expect(seen).toHaveLength(1);
        expect(seen[0]?.method).toBe("GET");
        for (const [q, v] of Object.entries(c.query ?? {}))
          expect(seen[0]?.url.searchParams.get(q)).toBe(v);
        for (const q of c.queryAbsent ?? []) expect(seen[0]?.url.searchParams.has(q)).toBe(false);
      }
    });
  }
});
