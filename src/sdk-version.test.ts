import { beforeEach, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import {
  compareVersions,
  resetSdkVersionNotices,
  sdkStatusOf,
  sdkVersionNotice,
} from "./config.js";
import { Bivrotha, SDK_VERSION } from "./index.js";

const NAME = "bivrotha-node";

type Case = {
  name: string;
  config: unknown;
  reloads: number;
  expect: { status: Record<string, unknown>; logs: number; codes: string[] };
};
const cases = (whole as unknown as { sdkVersions: { cases: Case[] } }).sdkVersions.cases;

beforeEach(() => resetSdkVersionNotices());

it("compares by number and sdkStatusOf reads the three states", () => {
  expect(compareVersions("0.9.0", "0.10.0")).toBe(-1);
  expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBe(-1);
  const cfg = { sdkVersions: { [NAME]: { minSupported: "0.2.0", recommended: "0.4.1" } } };
  expect(sdkStatusOf(undefined, NAME, "0.1.0").status).toBe("ok");
  expect(sdkStatusOf(cfg, NAME, "0.1.0").status).toBe("below_min_supported");
  expect(sdkStatusOf(cfg, NAME, "0.3.0").status).toBe("update_recommended");
  expect(sdkStatusOf(cfg, NAME, "0.4.1").status).toBe("ok");
});

it("the notice is one per code, carries the message and the stability page", () => {
  const cfg = { sdkVersions: { [NAME]: { minSupported: "9.0.0", message: "Please update" } } };
  const st = sdkStatusOf(cfg, NAME, "0.4.0");
  const n = sdkVersionNotice(cfg, st);
  expect(n?.level).toBe("warn");
  expect(n?.line).toContain("sdk_below_min_supported");
  expect(n?.line).toContain("Please update");
  expect(n?.line).toContain("https://bivrotha.com/docs/sdk-stability");
  expect(sdkVersionNotice(cfg, st)).toBeUndefined();
});

for (const c of cases) {
  it(`conformance: ${c.name}`, async () => {
    const fill = (v: unknown) =>
      JSON.parse(JSON.stringify(v).replaceAll("$self", NAME).replaceAll("$own", SDK_VERSION));
    const f: typeof fetch = async () => new Response(JSON.stringify(fill(c.config)));
    const lines: string[] = [];
    const sink = (m: string) => void lines.push(m);
    const bv = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "bvk_k",
      propertyId: "p",
      fetch: f,
      logger: { warn: sink, info: sink, error: () => {} },
      remoteConfig: { refreshMs: 0 },
    });
    expect(bv.sdkStatus().status).toBe("ok");
    for (let i = 0; i < c.reloads; i++) {
      await new Promise((r) => setTimeout(r, 2)); // refreshMs 0: each call after this reloads
      await bv.configReady();
    }
    expect(lines).toHaveLength(c.expect.logs);
    for (const code of c.expect.codes) expect(lines.join("\n")).toContain(code);
    expect(bv.sdkStatus()).toMatchObject({
      name: NAME,
      version: SDK_VERSION,
      ...fill(c.expect.status),
    });
    await bv.shutdown();
  });
}

it("sdkStatus is typed and cheap before any config", () => {
  const bv = new Bivrotha({
    baseUrl: "https://e",
    apiKey: "bvk_k",
    propertyId: "p",
    remoteConfig: false,
  });
  expect(bv.sdkStatus()).toEqual({
    name: NAME,
    version: SDK_VERSION,
    status: "ok",
    minSupported: null,
    recommended: null,
  });
});
