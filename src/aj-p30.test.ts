import { describe, expect, it, vi } from "vitest";
import vectors from "../../flags-v2-vectors.json" with { type: "json" };
import {
  type Decision,
  type EvalContext,
  evaluateWith,
  FLAGS_SDK_LEVEL,
  type Flag,
  LocalFlags,
  parseSemver,
} from "./flags.js";

type Case = { name: string; flag: string; ctx: EvalContext; expect: Decision };
const v4 = (vectors as unknown as { v4: { flags: Flag[]; cases: Case[] } }).v4;

describe("flags level 3 vectors (AJ-70, AJ-73)", () => {
  it.each(v4.cases)("$name", (c) => {
    const f = v4.flags.find((x) => x.key === c.flag) as Flag;
    const { rule_id: _ruleId, ...got } = evaluateWith(f, c.ctx); // rule_id rides on the Decision (AJ-71); the vectors predate it
    expect(got).toEqual(c.expect);
  });
});

describe("parseSemver", () => {
  it("reads up to three integers, ignoring v and a suffix", () => {
    expect(parseSemver("3.10.0")).toEqual([3, 10, 0]);
    expect(parseSemver("v3.2")).toEqual([3, 2, 0]);
    expect(parseSemver("1.2.3-rc.1+b5")).toEqual([1, 2, 3]);
  });
  it.each(["", "abc", "1..2", "1.2.3.4", "1.x", "-1", "v", 3, null])("%j is not a version", (s) => {
    expect(parseSemver(s)).toBeNull();
  });
});

const inv: Flag = {
  key: "inventory_v2",
  enabled: true,
  default_variant: "control",
  bucket_by: "group:store",
  variants: [
    { key: "control", weight: 50 },
    { key: "b", weight: 50 },
  ],
};
const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { etag: '"e1"' } });
const setup = (flags: Flag[], onError = vi.fn()) => {
  const exposure = vi.fn(async (..._a: unknown[]) => true);
  const f = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => json({ version: 2, environment: "prod", flags }));
  const lf = new LocalFlags(
    {
      baseUrl: "https://e",
      headers: {},
      fetch: f,
      sleep: async () => {},
      consented: () => true,
      exposure,
    },
    { mode: "manual", onError },
  );
  return { lf, exposure, f, onError };
};

describe("bucket_by group (AJ-70)", () => {
  it("gives two people of one group the same variant and one exposure", async () => {
    const { lf, exposure } = setup([inv]);
    await lf.ready();
    const a = lf.variant("inventory_v2", { accountId: "u_1", groups: { store: "s_9" } });
    const b = lf.variant("inventory_v2", { accountId: "u_2", groups: { store: "s_9" } });
    expect(a).toBe("b");
    expect(b).toBe("b");
    expect(exposure).toHaveBeenCalledTimes(1);
    expect(exposure.mock.calls[0]?.[3]).toMatchObject({ group_kind: "store", group_id: "s_9" }); // plus rule_id (AJ-71)
  });
  it("serves the default and records nothing without a group of the kind", async () => {
    const { lf, exposure } = setup([inv]);
    await lf.ready();
    expect(lf.variant("inventory_v2", { accountId: "u_1" })).toBe("control");
    expect(lf.variant("inventory_v2", { accountId: "u_2" })).toBe("control");
    expect(lf.variant("inventory_v2", { accountId: "u_1", groups: { team: "s_9" } })).toBe(
      "control",
    );
    expect(exposure).not.toHaveBeenCalled();
  });
  it("exposes each group once", async () => {
    const { lf, exposure } = setup([inv]);
    await lf.ready();
    for (const store of ["s_9", "store-9", "s_9", "store-9"])
      lf.variant("inventory_v2", { accountId: "u_1", groups: { store } });
    expect(exposure).toHaveBeenCalledTimes(2);
  });
  it("resolve() fills the groups from the lookup; what the caller passes wins", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url) =>
        String(url).includes("subject=")
          ? json({
              segments: [],
              traits: {},
              preferences: {},
              groups: { store: "s_9", team: "t_1" },
            })
          : json({ version: 2, flags: [inv] }),
      );
    const lf = new LocalFlags(
      {
        baseUrl: "https://e",
        headers: {},
        fetch: f,
        sleep: async () => {},
        consented: () => true,
        exposure: vi.fn(async () => true),
      },
      { mode: "manual" },
    );
    await lf.ready();
    const u = await lf.resolve({ accountId: "u_1" });
    expect(u.groups).toEqual({ store: "s_9", team: "t_1" });
    expect(lf.variant("inventory_v2", u)).toBe("b");
    const over = await lf.resolve({ accountId: "u_1", groups: { store: "store-9" } });
    expect(over.groups).toEqual({ store: "store-9", team: "t_1" });
  });
});

describe("min_sdk (AJ-73)", () => {
  const newer: Flag = { ...inv, key: "newer", bucket_by: "subject", min_sdk: FLAGS_SDK_LEVEL + 1 };
  it("serves the default of a flag written for a newer evaluator and says so once", async () => {
    const { lf, exposure, onError } = setup([newer]);
    await lf.ready();
    for (const id of ["u10", "u11", "u12"])
      expect(lf.evaluate("newer", { accountId: id })).toEqual({
        variant: "control",
        value: "control",
        exposure: false,
      });
    expect(exposure).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String((onError.mock.calls[0]?.[0] as Error).message)).toContain(
      `needs flags SDK level ${FLAGS_SDK_LEVEL + 1}`,
    );
  });
  it("serves a flag at this SDK's level", async () => {
    const { lf, onError } = setup([{ ...newer, min_sdk: FLAGS_SDK_LEVEL, rollout_pct: 100 }]);
    await lf.ready();
    expect(lf.evaluate("newer", { accountId: "u10" }).exposure).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });
});
