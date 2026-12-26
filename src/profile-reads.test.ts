// PF-9, PF-7, PF-113: conditional reads, read-your-writes and chunked batches (sdk/conformance.d/pf-p6.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type ProfileOptions } from "./index.js";

interface Call {
  op: "profile" | "profiles";
  subject?: string;
  count?: number;
  opts?: ProfileOptions & { fresh?: boolean };
  respond?: { status: number; headers?: Record<string, string>; body?: unknown };
}
interface Expect {
  headers?: Record<string, string>;
  headerAbsent?: string[];
  query?: Record<string, string>;
  chunks?: number[];
  result?: Record<string, unknown>;
  resultLength?: number;
}
interface Case {
  name: string;
  calls: Call[];
  expect: Expect[];
}

describe("shared conformance suite: profile reads", () => {
  for (const c of (whole as unknown as { profileReads: { cases: Case[] } }).profileReads.cases) {
    it(c.name, async () => {
      let at = -1;
      const seen: { url: URL; headers: Headers; body: { subjects?: string[] } | null }[] = [];
      const f: typeof fetch = async (u, init) => {
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        seen.push({ url: new URL(String(u)), headers: new Headers(init?.headers), body });
        const r = c.calls[Math.max(at, 0)]?.respond;
        if (!r) {
          // a batch: one unknown profile per subject sent
          const n = (body?.subjects ?? []).length;
          const profiles = Array.from({ length: n }, () => ({ known: false }));
          return new Response(JSON.stringify({ profiles }));
        }
        return new Response(r.status === 304 ? null : JSON.stringify(r.body ?? {}), {
          status: r.status,
          headers: r.headers ?? {},
        });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        propertyId: "p1",
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      for (const [i, call] of c.calls.entries()) {
        at = i;
        const before = seen.length;
        const out =
          call.op === "profile"
            ? await bv.profile(call.subject ?? "a", call.opts)
            : await bv.profiles(
                Array.from({ length: call.count ?? 0 }, (_, n) => `s${n}`),
                call.opts,
              );
        const e = c.expect[i] ?? {};
        const made = seen.slice(before);
        const last = made.at(-1);
        for (const [h, v] of Object.entries(e.headers ?? {})) expect(last?.headers.get(h)).toBe(v);
        for (const h of e.headerAbsent ?? []) expect(last?.headers.get(h)).toBeNull();
        for (const [q, v] of Object.entries(e.query ?? {}))
          expect(last?.url.searchParams.get(q)).toBe(v);
        if (e.chunks) expect(made.map((m) => m.body?.subjects?.length)).toEqual(e.chunks);
        if (e.result) expect(out).toMatchObject(e.result);
        if (e.resultLength !== undefined) expect(out).toHaveLength(e.resultLength);
      }
    });
  }
});
