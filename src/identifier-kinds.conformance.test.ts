// The identifier-kinds section of the one conformance file (F-P14): sdk/conformance.json, on a fake edge.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import type { OrgIdentifier } from "./identifier-kinds.js";
import { Bivrotha, type Purpose } from "./index.js";

interface Case {
  name: string;
  consent: string[];
  call: {
    event: string;
    props: Record<string, unknown>;
    subject: { accountId: string; identifiers: OrgIdentifier[] };
    purpose: string;
  };
  request: { path: string; query: string; subject: Record<string, unknown> };
}

describe("shared conformance suite: identifier kinds", () => {
  const cases = (whole as unknown as { identifierKinds: { cases: Case[] } }).identifierKinds.cases;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: { path: string; query: string; body: Record<string, unknown> }[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          path: url.pathname,
          query: url.search.replace(/^\?/, ""),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response("{}", { status: 202 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: c.consent as Purpose[],
        fetch: f,
        remoteConfig: false,
        flushAt: 1,
      });
      await bv.track(c.call.event, c.call.props, c.call.subject, c.call.purpose as Purpose);
      await bv.flush();
      expect(seen).toHaveLength(1);
      expect(seen[0]?.path).toBe(c.request.path);
      expect(seen[0]?.query).toBe(c.request.query);
      const body = seen[0]?.body ?? {};
      const sent = (body.events as Record<string, unknown>[] | undefined)?.[0] ?? body;
      expect(sent.subject).toEqual(c.request.subject);
    });
  }
});
