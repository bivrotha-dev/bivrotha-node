// CS-62: age band on consent.set and on events (sdk/conformance.d/cs-p31.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

const defined = <T>(v: T | null | undefined): T => v as T;

interface Case {
  name: string;
  call: Json;
  expect: { method: string; path: string; body?: Record<string, unknown>; bodyAbsent?: string[] };
}

function client() {
  const seen: { method: string; url: URL; body: Json }[] = [];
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

describe("shared conformance suite: age band", () => {
  for (const c of (whole as unknown as { ageBand: { cases: Case[] } }).ageBand.cases) {
    it(c.name, async () => {
      const { bv, seen } = client();
      const k = c.call;
      expect(k.op).toBe("consent.set");
      await bv.consent.set(k.subject, k.purposes, k.opts);
      expect(seen).toHaveLength(1);
      const s = defined(seen[0]);
      expect(s.method).toBe(c.expect.method);
      expect(s.url.pathname).toBe(c.expect.path);
      if (c.expect.body) expect(s.body).toMatchObject(c.expect.body);
      for (const a of c.expect.bodyAbsent ?? []) expect(s.body).not.toHaveProperty(a);
    });
  }

  it("track sends subject.ageBand", async () => {
    const { bv, seen } = client();
    await bv.track("page_view", {}, { accountId: "a1", ageBand: "13_15" });
    await bv.flush();
    expect(seen).toHaveLength(1);
    // one event goes as itself, several as a batch
    expect((defined(seen[0]).body.events?.[0] ?? defined(seen[0]).body).subject).toMatchObject({
      accountId: "a1",
      ageBand: "13_15",
    });
  });

  it("consent.set with an adult band sends no grant", async () => {
    const { bv, seen } = client();
    await bv.consent.set("a1", [], { ageBand: "adult" });
    expect(defined(seen[0]).body).toMatchObject({ ageBand: "adult" });
    expect(defined(seen[0]).body).not.toHaveProperty("grant");
  });
});
