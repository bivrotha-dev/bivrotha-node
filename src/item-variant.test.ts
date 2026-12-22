// MK-37: the variant of a catalog item, against the shared itemVariants conformance section.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { type Flag, FlagStore, itemBucket, LocalFlags, variantForItem } from "./flags.js";

interface Section {
  bucket: { salt: string; flag: string; item: string; value: string }[];
  cases: { name: string; flag: Flag; variants: Record<string, string> }[];
}
const section = (whole as unknown as { itemVariants: Section }).itemVariants;

describe("variantForItem (item experiments)", () => {
  it("hashes item ids to the shared bucket values", () => {
    expect(section.bucket.length).toBeGreaterThan(0);
    for (const b of section.bucket)
      expect(itemBucket(b.salt, b.flag, b.item).toFixed(12)).toBe(b.value);
  });
  for (const c of section.cases)
    it(c.name, () => {
      for (const [item, want] of Object.entries(c.variants))
        expect(variantForItem(c.flag, item)).toBe(want);
    });

  it("spreads sequential ids over the arms", () => {
    const flag: Flag = {
      key: "title_style",
      enabled: true,
      default_variant: "control",
      variants: [
        { key: "control", weight: 50 },
        { key: "short", weight: 50 },
      ],
    };
    const n = { control: 0, short: 0 } as Record<string, number>;
    for (let i = 0; i < 1000; i++) {
      const v = variantForItem(flag, `sku-${1000 + i}`);
      n[v] = (n[v] ?? 0) + 1;
    }
    expect(n.control).toBeGreaterThan(430);
    expect(n.short).toBeGreaterThan(430);
  });

  it("answers from the cached ruleset: LocalFlags and FlagStore", async () => {
    const flag = section.cases[0]?.flag as Flag;
    const [item, want] = Object.entries(section.cases[0]?.variants ?? {})[3] ?? ["", ""];
    const store = new FlagStore({ load: async () => ({ flags: [flag] }), pollMs: 0 });
    expect(await store.variantForItem(flag.key, item)).toBe(want);
    expect(await store.variantForItem("missing", item, "fb")).toBe("fb");
    store.close();
    const t = {
      baseUrl: "http://edge.test",
      headers: {},
      fetch: (async () =>
        new Response(JSON.stringify({ flags: [flag] }), { status: 200 })) as typeof fetch,
      sleep: async () => {},
      consented: () => false,
      exposure: async () => undefined,
    };
    const lf = new LocalFlags(t, { mode: "manual" });
    await lf.ready();
    // no consent is needed: an item is not a person
    expect(lf.variantForItem(flag.key, item)).toBe(want);
    expect(lf.variantForItem("missing", item, "fb")).toBe("fb");
    lf.close();
  });
});
