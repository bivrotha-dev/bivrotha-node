import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.d/mk-p52.json" with { type: "json" };
import { Bivrotha } from "./index";
import { purposeName } from "./purposes";

// MK-90: conformance.d/mk-p52.json, section `profileContext`; MK-91: `aiPurposeNames`.
type Case = {
  name: string;
  call: { subject: string; opts: Record<string, unknown> };
  expect?: {
    method: string;
    path: string;
    query: Record<string, string>;
    queryAbsent?: string[];
  };
  body?: unknown;
  etag?: string;
  repeat?: boolean;
  error?: string;
};
const sections = whole as unknown as {
  profileContext: { cases: Case[] };
  aiPurposeNames: { cases: { input: string; canonical: string | null }[] };
};

const EMPTY = { known: false, purpose: "personalization", version: "0" };

describe("profileContext (MK-90)", () => {
  for (const c of sections.profileContext.cases)
    it(c.name, async () => {
      const seen: { method: string; path: string; query: Record<string, string> }[] = [];
      const inm: (string | null)[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: String(init?.method),
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        const sent = new Headers(init?.headers).get("if-none-match");
        inm.push(sent);
        if (c.etag && sent === c.etag) return new Response(null, { status: 304 });
        return new Response(JSON.stringify(c.body ?? EMPTY), {
          status: 200,
          headers: { "content-type": "application/json", ...(c.etag ? { etag: c.etag } : {}) },
        });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const run = () => bv.profileContext(c.call.subject, c.call.opts as never);
      if (c.error) {
        await expect(run()).rejects.toThrow(c.error);
        expect(seen).toEqual([]);
        return;
      }
      const first = await run();
      if (c.repeat) {
        const again = await run();
        expect(inm).toEqual([null, c.etag]);
        expect(again).toBe(first);
        // fresh: true asks again without the validator
        await bv.profileContext(c.call.subject, { ...c.call.opts, fresh: true } as never);
        expect(inm[2]).toBeNull();
        return;
      }
      const want = c.expect as NonNullable<Case["expect"]>;
      expect(seen[0]?.method).toBe(want.method);
      expect(seen[0]?.path).toBe(want.path);
      expect(seen[0]?.query).toMatchObject(want.query);
      for (const k of want.queryAbsent ?? []) expect(seen[0]?.query).not.toHaveProperty(k);
    });
});

describe("AI purpose names (MK-91)", () => {
  for (const c of sections.aiPurposeNames.cases)
    it(`${JSON.stringify(c.input)} is ${c.canonical}`, () => {
      expect(purposeName(c.input) ?? null).toBe(c.canonical);
    });
});
