import { describe, expect, it, vi } from "vitest";
import { type Flag, LocalFlags } from "./flags.js";

const flag = (epoch?: number): Flag => ({
  key: "checkout",
  enabled: true,
  default_variant: "control",
  variants: [
    { key: "control", weight: 50 },
    { key: "b", weight: 50 },
  ],
  ...(epoch === undefined ? {} : { epoch }),
});

describe("exposure epoch (AJ-83)", () => {
  it("sends the exposure again after the epoch was raised, and not before", async () => {
    let doc = flag();
    const exposure = vi.fn(async (..._a: unknown[]) => true);
    const f = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(JSON.stringify({ version: 2, environment: "prod", flags: [doc] }), {
          status: 200,
        }),
    );
    const lf = new LocalFlags(
      {
        baseUrl: "https://e",
        headers: {},
        fetch: f,
        sleep: async () => {},
        consented: () => true,
        exposure,
      },
      { mode: "manual" },
    );
    await lf.ready();
    const user = { anonymousId: "u1" };
    lf.evaluate("checkout", user, "control");
    lf.evaluate("checkout", user, "control");
    expect(exposure).toHaveBeenCalledTimes(1);
    doc = flag(1);
    await lf.refresh();
    lf.evaluate("checkout", user, "control");
    lf.evaluate("checkout", user, "control");
    expect(exposure).toHaveBeenCalledTimes(2);
    lf.close();
  });
});
