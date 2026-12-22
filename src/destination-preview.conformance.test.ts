import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: "destinations.preview"; id: string; event?: Record<string, unknown> };
  exchange: {
    request: { method: string; path: string; body: unknown };
    status: number;
    response: unknown;
  };
  result: unknown;
}

// The cases come from sdk/conformance.d/in-p12.json, merged into sdk/conformance.json by `node tools/sdk-surface.mjs --build`.
const file = whole as unknown as { destinationPreview: { cases: Case[] } };

describe("shared conformance suite: destinationPreview", () => {
  for (const c of file.destinationPreview.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body)),
        });
        return new Response(JSON.stringify(c.exchange.response), { status: c.exchange.status });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      expect(await admin.destinations.preview(c.call.id, c.call.event)).toEqual(c.result);
      expect(seen).toEqual([c.exchange.request]);
    });
  }
});
