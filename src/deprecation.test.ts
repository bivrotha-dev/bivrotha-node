import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import suite from "../testdata/conformance.json" with { type: "json" };

// A fresh module per test: the set of codes already warned about is process-wide.
const load = async () => {
  vi.resetModules();
  return { dep: await import("./deprecation.js"), sdk: await import("./index.js") };
};
const client = (sdk: Awaited<ReturnType<typeof load>>["sdk"], o: object = {}) =>
  new sdk.Bivrotha({
    baseUrl: "https://e/",
    apiKey: "bvk_k",
    propertyId: "p",
    consent: ["analytics"],
    remoteConfig: false,
    onError: () => {},
    ...o,
  });

describe("deprecation warnings (DX-53)", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    vi.unstubAllEnvs();
  });

  it("the maxRetries option warns exactly once with BV-DEP-0006 and still applies", async () => {
    const { sdk } = await load();
    const a = client(sdk, { maxRetries: 5 });
    client(sdk, { maxRetries: 2 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe(
      "[bivrotha] BV-DEP-0006: maxRetries is deprecated since 0.4.0 and is removed in 0.6.0; use retry.maxRetries. https://bivrotha.com/docs/deprecation-policy#bv-dep-0006",
    );
    await a.shutdown();
  });

  it("retry.maxRetries is the supported form and does not warn", async () => {
    const { sdk } = await load();
    await client(sdk, { retry: { maxRetries: 5 } }).shutdown();
    expect(warn).not.toHaveBeenCalled();
  });

  it("goes through the client's logger when there is one, silent when it has no warn", async () => {
    const a = await load();
    const logger = { warn: vi.fn() };
    await client(a.sdk, { maxRetries: 1, logger }).shutdown();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0]?.[0])).toContain("BV-DEP-0006");
    const b = await load();
    await client(b.sdk, { maxRetries: 1, logger: {} }).shutdown();
    expect(warn).not.toHaveBeenCalled();
  });

  it("is silent with BIVROTHA_SILENCE_DEPRECATIONS=1", async () => {
    vi.stubEnv("BIVROTHA_SILENCE_DEPRECATIONS", "1");
    const { sdk } = await load();
    await client(sdk, { maxRetries: 1 }).shutdown();
    expect(warn).not.toHaveBeenCalled();
  });
});

// The `deprecations` section of the one conformance file: every SDK that warns writes these lines.
type DeprecationCase = {
  name: string;
  code: string;
  symbol: string;
  since: string;
  removeIn: string;
  successor: string;
  env: Record<string, string>;
  calls: number;
  writes: number;
  message?: string;
};
const { deprecations } = suite as unknown as { deprecations: { cases: DeprecationCase[] } };

describe("conformance: deprecations", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    vi.unstubAllEnvs();
  });
  for (const c of deprecations.cases)
    it(c.name, async () => {
      for (const [k, v] of Object.entries(c.env)) vi.stubEnv(k, v);
      const { dep } = await load();
      for (let i = 0; i < c.calls; i++)
        dep.warnDeprecated(c.code, c.symbol, c.since, c.removeIn, c.successor);
      expect(warn).toHaveBeenCalledTimes(c.writes);
      if (c.message) expect(warn.mock.calls[0]?.[0]).toBe(c.message);
    });
});
