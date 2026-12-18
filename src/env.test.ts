import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Admin } from "./admin.js";
import { envDefault } from "./env.js";
import { withEnvDefaults } from "./index.js";

const clear = () => {
  for (const p of ["BIVROTHA_", "NET_"])
    for (const n of ["API_KEY", "PROPERTY_ID", "EDGE_URL", "API_URL", "TOKEN", "ORG", "API_TOKEN"])
      vi.stubEnv(p + n, "");
};
beforeEach(clear);
afterEach(() => vi.unstubAllEnvs());

describe("shared env defaults (CLI-1)", () => {
  it("BIVROTHA_* wins over the deprecated NET_* names", () => {
    vi.stubEnv("NET_ORG", "old");
    expect(envDefault("ORG")).toBe("old");
    vi.stubEnv("BIVROTHA_ORG", "new");
    expect(envDefault("ORG")).toBe("new");
    vi.stubEnv("NET_API_TOKEN", "legacy");
    expect(envDefault("TOKEN")).toBe("legacy");
  });

  it("fills only unset client options", () => {
    vi.stubEnv("BIVROTHA_API_KEY", "bvk_env");
    vi.stubEnv("BIVROTHA_PROPERTY_ID", "p_env");
    vi.stubEnv("BIVROTHA_EDGE_URL", "https://edge.env");
    expect(withEnvDefaults({})).toMatchObject({
      apiKey: "bvk_env",
      propertyId: "p_env",
      baseUrl: "https://edge.env",
    });
    expect(withEnvDefaults({ apiKey: "bvk_x", region: "eu" })).toMatchObject({ apiKey: "bvk_x" });
    expect(withEnvDefaults({ region: "eu" }).baseUrl).toBeUndefined();
  });

  it("Admin reads BIVROTHA_TOKEN when no token is passed", () => {
    expect(() => new Admin()).toThrow(/BIVROTHA_TOKEN/);
    vi.stubEnv("BIVROTHA_TOKEN", "t");
    expect(() => new Admin()).not.toThrow();
  });
});
