// EV-92, EV-93: events about a group and no person, and the group parent (sdk/conformance.d/ev-p42.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

interface Case {
  name: string;
  call: Record<string, any>;
  expect: { method: string; path: string; body: any; bodyAbsent?: string[] };
}

function client() {
  const seen: { method: string; url: URL; body: any }[] = [];
  const f: typeof fetch = async (u, init) => {
    seen.push({
      method: String(init?.method),
      url: new URL(String(u)),
      body: JSON.parse(String(init?.body ?? "null")),
    });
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

describe("shared conformance suite: group events", () => {
  for (const c of (whole as unknown as { groupEvents: { cases: Case[] } }).groupEvents.cases) {
    it(c.name, async () => {
      const { bv, seen } = client();
      const k = c.call;
      if (k.op === "trackGroup") {
        expect(await bv.trackGroup(k.groupId, k.event, k.attributes)).toBe(true);
        await bv.flush();
      } else {
        expect(k.op).toBe("setGroup");
        await bv.setGroup(k.groupId, k.body);
      }
      expect(seen).toHaveLength(1);
      const s = seen[0]!;
      expect(s.method).toBe(c.expect.method);
      expect(s.url.pathname).toBe(c.expect.path);
      expect(s.body).toMatchObject(c.expect.body);
    });
  }

  it("trackGroup leaves no person beside the group, and keeps the purpose gate", async () => {
    const { bv, seen } = client();
    await bv.trackGroup("store:981", "stock_counted", { skus: 1 }, { purpose: "analytics" });
    await bv.flush();
    const subject = seen[0]!.body.subject;
    expect(subject).toEqual({ groupId: "store:981" });
    expect(seen[0]!.body).not.toHaveProperty("groupId");
    expect(await bv.trackGroup("store:981", "x", {}, { purpose: "advertising" })).toBe(false);
    await expect(bv.trackGroup("", "x")).rejects.toThrow(/groupId/);
  });
});
