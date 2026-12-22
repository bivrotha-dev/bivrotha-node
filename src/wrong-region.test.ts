// The server cases of the `wrongRegion` section of sdk/conformance.json (CS-56).
import { describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, type BivrothaError, WrongRegionError } from "./index.js";

type Case = {
  name: string;
  scopes: string[];
  response: { status: number; body: unknown };
  steps: { do: string; name?: string; subject?: string }[];
  expect: {
    requests: number;
    status?: string;
    region?: string;
    endpoint?: string;
    errorCode?: string;
    retryable?: boolean;
    queued?: number;
  };
};
const cases = (whole as unknown as { wrongRegion: { cases: Case[] } }).wrongRegion.cases.filter(
  (c) => c.scopes.includes("server"),
);

describe("wrong_region (CS-56)", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const f = vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify(c.response.body), { status: c.response.status }),
      );
      const errors: unknown[] = [];
      const bv = new Bivrotha({
        baseUrl: "https://e/",
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
        remoteConfig: false,
        flushAt: 1,
        retry: { maxRetries: 3, baseMs: 0, maxMs: 0 },
        sleep: async () => {},
        onError: (e: unknown) => void errors.push(e),
        logger: { warn: () => {}, error: () => {} },
      } as never);
      let thrown: unknown;
      for (const s of c.steps) {
        if (s.do === "track") await bv.track(s.name ?? "e", {}, { accountId: "u" });
        else if (s.do === "flush") await bv.flush();
        else if (s.do === "profile") {
          await bv.profile(s.subject ?? "u").catch((e: unknown) => {
            thrown = e;
          });
        } else throw new Error(`unknown step ${s.do}`);
      }
      expect(f).toHaveBeenCalledTimes(c.expect.requests);
      if (c.expect.queued !== undefined) expect(bv.pending).toBe(c.expect.queued);
      if (c.expect.region === undefined) {
        expect(bv.halted).toBeUndefined();
        return;
      }
      expect(bv.halted).toBeInstanceOf(WrongRegionError);
      expect(bv.halted).toMatchObject({
        code: "wrong_region",
        status: 421,
        region: c.expect.region,
        edgeRegion: "us",
        endpoint: c.expect.endpoint ?? "https://edge-eu.bivrotha.com",
        retryable: false,
      });
      // reported once to onError when it happened, not once per later call
      expect(errors.filter((e) => e instanceof WrongRegionError)).toHaveLength(1);
      if (c.expect.errorCode) {
        expect(thrown).toBeInstanceOf(WrongRegionError);
        expect((thrown as BivrothaError).code).toBe(c.expect.errorCode);
        expect(thrown).toBe(bv.halted); // the same error, no request made
      }
    });
  }
});
