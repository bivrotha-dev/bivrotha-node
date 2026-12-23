// CS-13, CS-15, CS-16: scope, wait and state (sdk/conformance.d/cs-p5.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.d/cs-p5.json";
import { Bivrotha, ConsentWaitTimeoutError, type Purpose } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

const defined = <T>(v: T | null | undefined): T => v as T;

interface Case {
  name: string;
  call: Json;
  respond?: { status: number; body: unknown };
  expect: {
    method: string;
    path: string;
    body?: Record<string, unknown>;
    bodyAbsent?: string[];
    query?: Record<string, string>;
    queryAbsent?: string[];
    result?: Record<string, unknown>;
  };
  throws?: { name: string; changeId?: string };
}
const suite = (
  whole as unknown as {
    consentScope: {
      cases: Case[];
      stateGolden: {
        answer: { state: Record<string, { value: string }> };
        expect: Record<string, string[]>;
      };
    };
  }
).consentScope;

describe("shared conformance suite: consent scope, wait and state", () => {
  for (const c of suite.cases) {
    it(c.name, async () => {
      const seen: { method: string; url: URL; body: Json }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: String(init?.method),
          url: new URL(String(u)),
          body: JSON.parse(String(init?.body ?? "null")),
        });
        return new Response(JSON.stringify(c.respond?.body ?? {}), {
          status: c.respond?.status ?? 200,
        });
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
      const k = c.call;
      const run = async (): Promise<unknown> => {
        switch (k.op) {
          case "consent.set":
            return bv.consent.set(k.subject, k.purposes, k.opts);
          case "consent.revoke":
            return bv.consent.revoke(k.subject, undefined, k.opts);
          case "consent.get":
            return bv.consent.get(k.subject, k.opts);
          default:
            throw new Error(`unknown op ${k.op}`);
        }
      };
      if (c.throws) {
        const e = await run().then(
          () => undefined,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(ConsentWaitTimeoutError);
        expect((e as Error).name).toBe(c.throws.name);
        if (c.throws.changeId)
          expect((e as ConsentWaitTimeoutError).changeId).toBe(c.throws.changeId);
      } else {
        const r = await run();
        if (c.expect.result) expect(r).toMatchObject(c.expect.result);
      }
      expect(seen).toHaveLength(1);
      const s = defined(seen[0]);
      const e = c.expect;
      expect(s.method).toBe(e.method);
      expect(s.url.pathname).toBe(e.path);
      if (e.body) expect(s.body).toMatchObject(e.body);
      for (const a of e.bodyAbsent ?? []) expect(s.body ?? {}).not.toHaveProperty(a);
      for (const [q, v] of Object.entries(e.query ?? {})) expect(s.url.searchParams.get(q)).toBe(v);
      for (const q of e.queryAbsent ?? []) expect(s.url.searchParams.has(q)).toBe(false);
    });
  }

  it("the state golden holds every value the docs name", () => {
    const { answer, expect: want } = suite.stateGolden;
    for (const [value, purposes] of Object.entries(want))
      for (const p of purposes) expect(answer.state[p]?.value).toBe(value);
  });
});
