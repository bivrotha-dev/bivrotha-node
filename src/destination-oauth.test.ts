import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: {
    op: "destinations.oauthStart" | "destinations.oauthDisconnect";
    id: string;
    redirectAfter?: string;
  };
  exchange: {
    request: {
      method: string;
      path: string;
      query: Record<string, string>;
      body?: Record<string, unknown>;
    };
    status: number;
    response: unknown;
  };
  result: unknown;
}

describe("shared conformance suite: destinationOAuth (IN-18)", () => {
  for (const c of (whole as unknown as { destinationOAuth: { cases: Case[] } }).destinationOAuth
    .cases) {
    it(c.name, async () => {
      const seen: {
        method?: string | undefined;
        path: string;
        query: Record<string, string>;
        body?: unknown;
      }[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(c.exchange.response), { status: c.exchange.status });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const got =
        c.call.op === "destinations.oauthStart"
          ? await admin.destinations.oauthStart(
              c.call.id,
              c.call.redirectAfter ? { redirectAfter: c.call.redirectAfter } : undefined,
            )
          : await admin.destinations.oauthDisconnect(c.call.id);
      expect(got).toEqual(c.result);
      const want = c.exchange.request;
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ method: want.method, path: want.path, query: want.query });
      if (want.body) expect(seen[0]?.body).toMatchObject(want.body);
    });
  }
});
