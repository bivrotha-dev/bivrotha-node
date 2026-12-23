// MK-92, MK-93: suggestion feedback helpers (sdk/conformance.d/mk-p53.json, section suggestionFeedback).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

type Call = [string, Record<string, unknown>];
interface Case {
  name: string;
  calls: Call[];
  expect: { events: [string, Record<string, unknown>][] };
}
const cases = (whole as unknown as { suggestionFeedback: { cases: Case[] } }).suggestionFeedback
  .cases;

function client(seen: Json[]) {
  const f: typeof fetch = async (_u, init) => {
    // one event goes to /v1/events as itself, more to /v1/batch as {events}
    const body = JSON.parse(String(init?.body ?? "null"));
    seen.push(...(body.events ?? [body]));
    return new Response("{}", { status: 200 });
  };
  return new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    consent: ["analytics"] as Purpose[],
    fetch: f,
    sleep: async () => {},
    remoteConfig: false,
    flushAt: 1,
  });
}

describe("shared conformance suite: suggestion feedback", () => {
  for (const c of cases)
    it(c.name, async () => {
      const seen: Json[] = [];
      const bv = client(seen);
      for (const [method, props] of c.calls) {
        const send = (
          bv.suggestions as unknown as Record<string, (p: unknown, w: unknown) => Promise<boolean>>
        )[method];
        expect(await send?.(props, { accountId: "a1" })).toBe(true);
      }
      await bv.flush();
      expect(seen.map((e) => [e.eventName ?? e.event, e.attributes ?? e.properties])).toEqual(
        c.expect.events,
      );
    });
});

describe("profile set option (MK-92)", () => {
  it("is sent as ?set= and checked before the call", async () => {
    const urls: string[] = [];
    const f: typeof fetch = async (u) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ known: true }), { status: 200 });
    };
    const bv = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      consent: ["personalization"] as Purpose[],
      fetch: f,
      sleep: async () => {},
      remoteConfig: false,
    });
    await bv.profile("u1", { set: "listing_priors" });
    expect(new URL(urls[0] as string).searchParams.get("set")).toBe("listing_priors");
    await expect(bv.profile("u1", { set: "Listing Priors" })).rejects.toThrow(RangeError);
    expect(urls).toHaveLength(1);
  });
});
