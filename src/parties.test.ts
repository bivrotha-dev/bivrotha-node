// MK-63: events with parties (sdk/conformance.d/f-p11.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

interface Case {
  name: string;
  call: {
    event: string;
    props: Record<string, unknown>;
    subject: Record<string, string>;
    opts: Json;
  };
  expect: {
    subject?: Record<string, unknown>;
    parties?: unknown[];
    partiesAbsent?: boolean;
    throws?: string;
  };
}

function client() {
  const seen: Json[] = [];
  const f: typeof fetch = async (_u, init) => {
    seen.push(JSON.parse(String(init?.body ?? "null")));
    return new Response("{}", { status: 200 });
  };
  const bv = new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    consent: ["analytics"] as Purpose[],
    fetch: f,
    sleep: async () => {},
    remoteConfig: false,
    flushAt: 1,
  });
  return { bv, seen };
}

describe("shared conformance suite: parties", () => {
  for (const c of (whole as unknown as { parties: { cases: Case[] } }).parties.cases) {
    it(c.name, async () => {
      const { bv, seen } = client();
      const k = c.call;
      if (c.expect.throws) {
        await expect(bv.track(k.event, k.props, k.subject, k.opts)).rejects.toThrow(
          c.expect.throws,
        );
        await bv.flush();
        expect(seen).toHaveLength(0);
        return;
      }
      await bv.track(k.event, k.props, k.subject, k.opts);
      await bv.flush();
      expect(seen).toHaveLength(1);
      const e = seen[0].events?.[0] ?? seen[0];
      if (c.expect.subject) expect(e.subject).toMatchObject(c.expect.subject);
      if (c.expect.parties) expect(e.parties).toEqual(c.expect.parties);
      if (c.expect.partiesAbsent) expect(e).not.toHaveProperty("parties");
    });
  }
});
