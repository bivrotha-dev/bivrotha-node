import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, withEnvDefaults } from "./index.js";

const hdr = (c: unknown[] | undefined, k: string) =>
  ((c?.[1] as RequestInit | undefined)?.headers as Record<string, string> | undefined)?.[k];
const ok = async () => new Response(JSON.stringify({ accepted: 1, test: 1 }), { status: 202 });
const mk = (f: typeof fetch, o: Record<string, unknown> = {}) =>
  new Bivrotha({
    baseUrl: "https://e/",
    apiKey: "bvk_k",
    propertyId: "p",
    consent: ["analytics"],
    fetch: f,
    remoteConfig: false,
    flushAt: 1,
    onError: () => {},
    logger: { warn: () => {} },
    ...o,
  } as never);

beforeEach(() => vi.stubEnv("BIVROTHA_TEST", ""));
afterEach(() => vi.unstubAllEnvs());

describe("test mode (DX-94)", () => {
  it("the test option sends X-Bivrotha-Test: 1 on every edge call", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(ok);
    const c = mk(f, { test: true });
    await c.track("item_viewed", { a: 1 }, { accountId: "u" });
    await c.flush();
    expect(f.mock.calls.length).toBeGreaterThan(0);
    for (const call of f.mock.calls) expect(hdr(call, "x-bivrotha-test")).toBe("1");
  });

  it("sends no marker without the option", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(ok);
    const c = mk(f);
    await c.track("item_viewed", { a: 1 }, { accountId: "u" });
    await c.flush();
    expect(hdr(f.mock.calls[0], "x-bivrotha-test")).toBeUndefined();
  });

  it("BIVROTHA_TEST=1 turns it on, and an explicit option wins", () => {
    vi.stubEnv("BIVROTHA_TEST", "1");
    expect(withEnvDefaults({}).test).toBe(true);
    expect(withEnvDefaults({ test: false }).test).toBe(false);
    vi.stubEnv("BIVROTHA_TEST", "true");
    expect(withEnvDefaults({}).test).toBe(true);
    vi.stubEnv("BIVROTHA_TEST", "0");
    expect(withEnvDefaults({}).test).toBeUndefined();
  });

  it("logs the startup line with only BIVROTHA_TEST=1 set", () => {
    vi.stubEnv("BIVROTHA_TEST", "1");
    const warn = vi.fn();
    mk(vi.fn<typeof fetch>(), { logger: { warn } });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/test mode is on/);
  });

  it("logs one line at startup", () => {
    const warn = vi.fn();
    mk(vi.fn<typeof fetch>(), { test: true, logger: { warn } });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/test mode is on/);
  });
});

// The server cases of the `testMode` section of sdk/conformance.json.

type ServerCase = {
  name: string;
  scope: string;
  option: boolean | null;
  env: string | null;
  calls: {
    event: string;
    props: Record<string, unknown>;
    subject: Record<string, string>;
    purpose: string;
  }[];
  expect: { requests: number; marker: boolean };
};

describe("shared conformance suite: testMode", () => {
  const cases = (whole as unknown as { testMode: { cases: ServerCase[] } }).testMode.cases.filter(
    (c) => c.scope === "server",
  );
  for (const c of cases) {
    it(c.name, async () => {
      vi.stubEnv("BIVROTHA_TEST", c.env ?? "");
      const seen: (string | undefined)[] = [];
      const f: typeof fetch = async (_u, init) => {
        seen.push((init?.headers as Record<string, string>)?.["x-bivrotha-test"]);
        return new Response("{}", { status: 200 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "bvk_k",
        propertyId: "p",
        consent: ["analytics"],
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
        flushAt: 1,
        onError: () => {},
        logger: { warn: () => {} },
        ...(c.option === null ? {} : { test: c.option }),
      });
      for (const call of c.calls)
        await bv.track(call.event, call.props, call.subject, call.purpose as never);
      await bv.flush();
      expect(seen).toHaveLength(c.expect.requests);
      for (const h of seen) expect(h === "1").toBe(c.expect.marker);
    });
  }
});
