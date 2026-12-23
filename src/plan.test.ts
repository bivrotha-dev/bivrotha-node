import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadPlan, type PlanField, validateEvent, validateFields } from "./plan.js";
import { COUNTRIES, UNITS } from "./plan-data.js";

const repo = (p: string) => new URL(`../testdata/repo/${p}`, import.meta.url);
const read = (p: string) => JSON.parse(readFileSync(repo(p), "utf8")) as unknown;

describe("the offline validator agrees with the edge (EV-64)", () => {
  const doc = read("proto/testdata/schema-vectors.json") as {
    cases: {
      name: string;
      fields: PlanField[];
      attributes: Record<string, unknown>;
      issues: { path: string; rule: string; reason?: string }[];
    }[];
  };
  it("runs every shared vector", () => {
    expect(doc.cases.length).toBeGreaterThanOrEqual(50);
    const key = (is: { path: string; rule: string; reason?: string }[]) =>
      is.map((i) => `${i.path} ${i.rule} ${i.reason ?? ""}`).sort();
    for (const c of doc.cases)
      expect(key(validateFields(c.fields, c.attributes)), c.name).toEqual(key(c.issues));
  });
  it("keeps its copies of the value lists identical to data/", () => {
    expect([...COUNTRIES]).toEqual(read("data/countries.json"));
    expect(UNITS).toEqual(read("data/units.json"));
  });
});

const bundle = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  "x-bv-etag": "abc",
  $defs: {
    purchase: {
      type: "object",
      required: ["order_id", "revenue"],
      additionalProperties: false,
      properties: {
        order_id: { type: "string", minLength: 3 },
        revenue: {
          type: "object",
          "x-bv-type": "money",
          required: ["amount", "currency"],
          properties: {},
        },
        tier: { type: "string", enum: ["free", "pro"] },
        qty: { type: "integer", minimum: 1, maximum: 10 },
        tags: { type: "array", items: { type: "string", maxLength: 3 }, maxItems: 2 },
      },
    },
    item_added: {
      type: "object",
      "x-bv-aliases": ["add_to_cart"],
      required: [],
      properties: { item_id: { type: "string" } },
    },
  },
  "x-bv-traits": {
    type: "object",
    properties: { plan: { type: "string", enum: ["free", "pro", "team"] } },
  },
};

describe("validateEvent over a bundle", () => {
  const ok = { order_id: "o-1", revenue: { amount: "9.99", currency: "USD" } };
  it("passes a good event and names every problem of a bad one", () => {
    expect(validateEvent(bundle, "purchase", ok)).toEqual([]);
    const bad = validateEvent(bundle, "purchase", {
      order_id: "x",
      tier: "gold",
      qty: 11,
      tags: ["abcd", "b", "c"],
      extra: 1,
    });
    expect(bad.map((i) => `${i.path} ${i.rule}`).sort()).toEqual(
      [
        "$.order_id min_length",
        "$.revenue required",
        "$.tier type:enum",
        "$.qty maximum",
        "$.tags max_items",
        "$.tags[0] max_length",
        "$.extra unregistered_field",
      ].sort(),
    );
  });
  it("reports an event the plan does not list, resolves aliases, and exempts $ attributes", () => {
    expect(validateEvent(bundle, "not_in_plan", {})).toEqual([
      { path: "$", rule: "unknown_event" },
    ]);
    expect(validateEvent(bundle, "add_to_cart", { item_id: "i" })).toEqual([]);
    expect(validateEvent(bundle, "item_added", { item_id: "i", $original_name: "x" })).toEqual([]);
  });
  it("checks identify and traits against the trait plan, free-form without one", () => {
    expect(validateEvent(bundle, "identify", { plan: "Pro" })).toEqual([
      { path: "$.plan", rule: "type:enum" },
    ]);
    const links = { plan: "pro", $crm_url: "https://example.com/x" };
    expect(validateEvent(bundle, "traits", links)).toEqual([]);
    const { "x-bv-traits": _t, ...noTraits } = bundle;
    expect(validateEvent(noTraits, "traits", { anything: 1 })).toEqual([]);
  });
  it("reads the registry format and a saved GET /schemas list", () => {
    const fields = [{ name: "plan", type: "string", required: true }];
    const reg = loadPlan({ events: { signup: { fields } }, traits: { fields } });
    expect(validateEvent(reg, "signup", {})).toEqual([{ path: "$.plan", rule: "required" }]);
    expect(validateEvent(reg, "identify", {})).toEqual([{ path: "$.plan", rule: "required" }]);
    const list = loadPlan([
      { eventName: "signup", status: "active", jsonSchema: { fields } },
      { eventName: "old", status: "learned", jsonSchema: { fields } },
    ]);
    expect(validateEvent(list, "signup", { plan: "x" })).toEqual([]);
    expect(validateEvent(list, "old", {})).toEqual([{ path: "$", rule: "unknown_event" }]);
    expect(() => loadPlan({ nothing: true })).toThrow(/not a schema bundle/);
  });
});

describe("the shared conformance cases of the plan check (EV-63, EV-64)", () => {
  const { trackingPlan } = read("sdk/conformance.d/ev-p25.json") as {
    trackingPlan: {
      plan: Record<string, unknown>;
      cases: {
        name: string;
        event: string;
        attributes: Record<string, unknown>;
        expect: string[];
      }[];
    };
  };
  it("gives every case the issues the edge gives", () => {
    for (const c of trackingPlan.cases)
      expect(
        validateEvent(trackingPlan.plan, c.event, c.attributes)
          .map((i) => `${i.path} ${i.rule}`)
          .sort(),
        c.name,
      ).toEqual([...c.expect].sort());
  });
});
