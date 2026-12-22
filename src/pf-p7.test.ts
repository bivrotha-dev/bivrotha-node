// PF-100, PF-101, PF-103: the profileExplain section of sdk/conformance.json, on a fake edge.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha } from "./index.js";

interface Case {
  name: string;
  call: {
    op: "whyNot" | "profile";
    subject: string;
    key?: string;
    options?: Record<string, unknown>;
  };
  request?: { method: string; path: string; query: Record<string, string> };
  response?: unknown;
  result?: unknown;
  error?: boolean;
}

const cases = (whole as unknown as { profileExplain: { cases: Case[] } }).profileExplain.cases;

describe("shared conformance suite: profileExplain", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const seen: { method: string; path: string; query: Record<string, string> }[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: String(init?.method),
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(c.response ?? {}), { status: 200 });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const run = () =>
        c.call.op === "whyNot"
          ? bv.whyNot(c.call.subject, c.call.key ?? "", c.call.options as never)
          : bv.profile(c.call.subject, c.call.options as never);
      if (c.error) {
        await expect(run()).rejects.toThrow();
        expect(seen).toHaveLength(0);
        return;
      }
      expect(await run()).toMatchObject(c.result as object);
      expect(seen).toEqual([c.request]);
    });
  }
});
