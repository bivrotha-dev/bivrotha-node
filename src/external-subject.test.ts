// MK-65: subject.external (sdk/conformance.d/mk-p42.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type Purpose, type Subject } from "./index.js";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

const defined = <T>(v: T | null | undefined): T => v as T;

interface Case {
  name: string;
  call: { op: string; event: string; props: Record<string, unknown>; subject: Subject };
  expect?: { method: string; path: string; body: Json; subjectKeysAbsent?: string[] };
  throws?: string;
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

describe("shared conformance suite: external subjects", () => {
  for (const c of (whole as unknown as { externalSubjects: { cases: Case[] } }).externalSubjects
    .cases) {
    it(c.name, async () => {
      const { bv, seen } = client();
      const k = c.call;
      if (c.throws) {
        await expect(bv.track(k.event, k.props, k.subject)).rejects.toThrow(c.throws);
        expect(seen).toHaveLength(0);
        return;
      }
      expect(await bv.track(k.event, k.props, k.subject)).toBe(true);
      await bv.flush();
      expect(seen).toHaveLength(1);
      const s = defined(seen[0]);
      expect(s.method).toBe(c.expect?.method);
      expect(s.url.pathname).toBe(c.expect?.path);
      expect(s.body).toMatchObject(c.expect?.body);
      for (const key of c.expect?.subjectKeysAbsent ?? [])
        expect(s.body.subject).not.toHaveProperty(key);
    });
  }
});
