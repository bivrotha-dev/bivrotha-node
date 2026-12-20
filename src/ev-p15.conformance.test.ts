import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bivrotha, BivrothaError } from "./index.js";

const frag = JSON.parse(
  readFileSync(new URL("../testdata/conformance.d/ev-p15.json", import.meta.url), "utf8"),
) as {
  edgeLimits: {
    cases: {
      name: string;
      exchanges: { request: { method: string; path: string }; status: number; response: unknown }[];
      result?: Record<string, unknown>;
      error?: { status: number; code: string };
    }[];
  };
  idErrors: {
    cases: {
      name: string;
      call: { event: string; props: Record<string, unknown>; subject: Record<string, string> };
      response: { status: number; body: unknown };
      error: { status: number; code: string; fields: { path: string; rule: string }[] };
    }[];
  };
};

const mk = (f: typeof fetch) =>
  new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    propertyId: "p1",
    consent: ["analytics"],
    fetch: f,
    sleep: async () => {},
    remoteConfig: false,
    flushAt: 1,
    retry: { maxRetries: 0 },
  });

describe("shared conformance suite: edgeLimits", () => {
  for (const c of frag.edgeLimits.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const ex = queue.shift();
        seen.push({ method: init?.method, path: new URL(String(u)).pathname });
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const bv = mk(f);
      const out = await bv.limits().then(
        (v) => v,
        (e: unknown) => e,
      );
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      if (c.error) expect(out).toMatchObject(c.error);
      else expect(out).toMatchObject(c.result ?? {});
    });
  }
});

describe("shared conformance suite: idErrors", () => {
  for (const c of frag.idErrors.cases) {
    it(c.name, async () => {
      const f: typeof fetch = async () =>
        new Response(JSON.stringify(c.response.body), { status: c.response.status });
      let err: unknown;
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        propertyId: "p1",
        consent: ["analytics"],
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
        flushAt: 1,
        retry: { maxRetries: 0 },
        onError: (e) => {
          err = e;
        },
      });
      await bv.track(c.call.event, c.call.props, c.call.subject);
      await bv.flush();
      expect(err).toBeInstanceOf(BivrothaError);
      const e = err as BivrothaError;
      expect({ status: e.status, code: e.code }).toEqual({
        status: c.error.status,
        code: c.error.code,
      });
      expect(e.fields.map((x) => ({ path: x.path, rule: x.rule }))).toEqual(c.error.fields);
    });
  }
});
