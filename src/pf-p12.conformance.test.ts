// PF-24, PF-26: the group read's options and the group write's warnings (sdk/conformance.d/pf-p12.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type GroupSection } from "./index.js";

interface Case {
  name: string;
  call: {
    op: "getGroup" | "setGroup";
    group: string;
    options?: Record<string, unknown>;
    body?: Record<string, unknown>;
  };
  request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
  response: Record<string, unknown>;
}

describe("shared conformance suite: group read and write", () => {
  const section = (whole as unknown as { groupRead: { cases: Case[] } }).groupRead;
  for (const c of section.cases) {
    it(c.name, async () => {
      const seen: { url: URL; method: string; body?: unknown }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          url: new URL(String(u)),
          method: String(init?.method),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(c.response), { status: 200 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        propertyId: "p1",
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      const out =
        c.call.op === "getGroup"
          ? await bv.getGroup(c.call.group, c.call.options as { include?: GroupSection[] })
          : await bv.setGroup(c.call.group, c.call.body as { kind?: string });
      expect(out).toEqual(c.response);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.method).toBe(c.request.method);
      expect(seen[0]?.url.pathname).toBe(c.request.path);
      expect(Object.fromEntries(seen[0]?.url.searchParams ?? [])).toEqual(c.request.query ?? {});
      if (c.request.body) expect(seen[0]?.body).toEqual(c.request.body);
    });
  }
});
