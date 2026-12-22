// EV-105, EV-106: the refund helper (sdk/conformance.d/f-p44.json, section refundEvent).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose, type RefundInput } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

const defined = <T>(v: T | null | undefined): T => v as T;

interface Case {
  name: string;
  call: { op: string; input: RefundInput; refundId?: string };
  expect?: {
    eventName: string;
    eventId?: string;
    attributes: Record<string, unknown>;
    attributesAbsent?: string[];
  };
  throws?: string;
}

function client() {
  const seen: { events: Json[] }[] = [];
  const f: typeof fetch = async (_u, init) => {
    // one event goes to /v1/events as itself, more to /v1/batch as {events}
    const body = JSON.parse(String(init?.body ?? "null"));
    seen.push(body.events ? body : { events: [body] });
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

describe("shared conformance suite: refund event", () => {
  for (const c of (whole as unknown as { refundEvent: { cases: Case[] } }).refundEvent.cases) {
    it(c.name, async () => {
      const { bv, seen } = client();
      const run = () =>
        bv.refund(
          c.call.input,
          { accountId: "a1" },
          c.call.refundId ? { refundId: c.call.refundId } : undefined,
        );
      if (c.throws) {
        await expect(run()).rejects.toThrow(TypeError);
        await bv.flush();
        expect(seen).toHaveLength(0);
        return;
      }
      expect(await run()).toBe(true);
      await bv.flush();
      expect(seen).toHaveLength(1);
      const e = defined(defined(seen[0]).events[0]);
      expect(e.eventName).toBe(defined(c.expect).eventName);
      expect(e.attributes).toMatchObject(defined(c.expect).attributes);
      for (const a of defined(c.expect).attributesAbsent ?? [])
        expect(e.attributes).not.toHaveProperty(a);
      if (defined(c.expect).eventId) expect(e.eventId).toBe(defined(c.expect).eventId);
    });
  }

  it("a refundId longer than 128 characters is refused", async () => {
    const { bv } = client();
    await expect(bv.refund({ orderId: "o" }, {}, { refundId: "x".repeat(129) })).rejects.toThrow(
      TypeError,
    );
  });
});
