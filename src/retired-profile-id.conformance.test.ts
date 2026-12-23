// EV-87, EV-Q9: a profile read by a retired profile id (sdk/conformance.d/ev-p34.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

interface Case {
  name: string;
  call: { subject: string };
  response: Record<string, unknown>;
  result: Record<string, unknown>;
  absent?: string[];
}

describe("shared conformance suite: retired profile id", () => {
  for (const c of (whole as unknown as { retiredProfileId: { cases: Case[] } }).retiredProfileId
    .cases) {
    it(c.name, async () => {
      const f: typeof fetch = async () => new Response(JSON.stringify(c.response), { status: 200 });
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["personalization"] as Purpose[],
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      const got = (await bv.profile(c.call.subject)) as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(c.result)) expect(got[k]).toEqual(v);
      for (const k of c.absent ?? []) expect(got).not.toHaveProperty(k);
    });
  }
});
