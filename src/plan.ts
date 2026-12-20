/**
 * Offline tracking-plan checks (EV-64): `validateEvent(plan, "purchase", props)` answers the issues
 * the edge would, from the document `GET /api/v1/schemas/bundle` serves (or `bivrotha generate --api
 * --format json-schema` saves), with no network call. A port of network/internal/eventpolicy/schema.go
 * over the bundle's JSON Schema subset: the rule names are the edge's (`required`, `type:<type>`,
 * `unregistered_field`, `unknown_event`, `minimum`, `pattern`, ...) and proto/testdata/schema-vectors.json
 * is run against both, so they cannot drift apart silently.
 * @module
 */

import { readFileSync } from "node:fs";
import { COUNTRIES, UNITS } from "./plan-data.js";

/** One problem with an event: where (`$.plan`, `$.items[0].sku`) and which edge rule. */
export interface PlanIssue {
  path: string;
  rule: string;
  /** The machine reason of `type:money`, `type:quantity` and `type:units`. */
  reason?: string;
}

/** The constraint keys of a registry field (EV-59). */
interface Constraints {
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minItems?: number;
  maxItems?: number;
  each?: Constraints;
}

/** A registry field, as `GET /schemas` and `format=registry` carry it. */
export interface PlanField extends Constraints {
  name: string;
  type: string;
  of?: unknown;
  required?: boolean;
}

type Js = Record<string, unknown>;
type Typed = { type: string; of?: unknown };

/**
 * What `loadPlan` and `createTestClient({ plan })` take: a bundle document, a saved `GET /schemas`
 * list, or the path of a saved file.
 */
export type PlanSource = string | Js | readonly unknown[];

/** A compiled plan. */
export interface Plan {
  /** Event name to its fields. */
  events: Map<string, PlanField[]>;
  /** Alias to the event name it stands for. */
  aliases: Map<string, string>;
  /** The trait plan: absent = traits are free-form. */
  traits?: PlanField[];
  /** The bundle's ETag, when it carried one. */
  etag?: string;
}

const MAX_DEPTH = 8;
const MAX_PATTERN = 256;
const MAX_ITEM_REF = 256;
const MAX_URL = 2048;
const MAX_MONEY = 1e15; // 15 integer digits
const DECIMAL = /^-?[0-9]+(\.[0-9]+)?$/;
const CURRENCY = /^[A-Z]{3}$/;
const UNIT_CODE = /^[A-Z][A-Z0-9_]{1,11}$/;
const MAX_UNITS_DIGITS = 30; // a token with 18 decimals still fits the engine's exact numbers
const TAXONOMY = /^[a-z0-9_]+(\/[a-z0-9_]+)*$/;
const COUNTRY_SET = new Set(COUNTRIES);
const UNIT_DIM = new Map(Object.entries(UNITS).flatMap(([dim, us]) => us.map((u) => [u, dim])));

const BV_TYPES = new Set([
  "decimal",
  "money",
  "taxonomy_ref",
  "quantity",
  "duration",
  "percent",
  "country",
  "url",
  "item_ref",
  "units",
]);

const isObj = (v: unknown): v is Js => typeof v === "object" && v !== null && !Array.isArray(v);
const isCompiled = (p: unknown): p is Plan =>
  isObj(p) && p.events instanceof Map && p.aliases instanceof Map;

// ------------------------------------------------------------------ JSON Schema to registry fields

const numOf = (p: Js, k: string): number | undefined => {
  const v = p[k];
  return typeof v === "number" ? v : undefined;
};

/** The constraint keywords of one JSON Schema property, for the registry type it was read as. */
function constraintsOf(p: Js, type: string, of: unknown): Constraints {
  const out: Constraints = {};
  const plain = p["x-bv-type"] === undefined;
  if (plain || type === "decimal") {
    const [min, max] = [numOf(p, "minimum"), numOf(p, "maximum")];
    if (min !== undefined) out.min = min;
    if (max !== undefined) out.max = max;
  }
  if (!plain) return out;
  const [minLength, maxLength] = [numOf(p, "minLength"), numOf(p, "maxLength")];
  const [minItems, maxItems] = [numOf(p, "minItems"), numOf(p, "maxItems")];
  if (minLength !== undefined) out.minLength = minLength;
  if (maxLength !== undefined) out.maxLength = maxLength;
  if (typeof p.pattern === "string") out.pattern = p.pattern;
  if (minItems !== undefined) out.minItems = minItems;
  if (maxItems !== undefined) out.maxItems = maxItems;
  const inner = of as Partial<Typed> | undefined;
  const scalar = inner?.type !== undefined && !["array", "object"].includes(inner.type);
  if (type === "array" && isObj(p.items) && inner?.type && scalar) {
    const each = constraintsOf(p.items, inner.type, inner.of);
    if (Object.keys(each).length) out.each = each;
  }
  return out;
}

/** The registry type of one JSON Schema property. */
function typeOf(js: Js): Typed {
  const bv = js["x-bv-type"];
  if (typeof bv === "string" && BV_TYPES.has(bv)) {
    const of = js["x-bv-of"];
    if (bv === "quantity" && Array.isArray(of)) return { type: bv, of };
    if (bv === "item_ref" && typeof of === "string") return { type: bv, of };
    return { type: bv };
  }
  if (Array.isArray(js.enum)) return { type: "enum", of: js.enum };
  switch (js.type) {
    case "integer":
      return { type: "int" };
    case "number":
      return { type: "float" };
    case "boolean":
      return { type: "bool" };
    case "array":
      return { type: "array", of: isObj(js.items) ? typeOf(js.items) : { type: "string" } };
    case "object":
      return { type: "object", of: fieldsOfSchema(js) };
    default:
      return { type: js.type === "string" && js.format === "date-time" ? "timestamp" : "string" };
  }
}

/** The registry fields of a JSON Schema object (`properties` and `required`). */
export function fieldsOfSchema(js: Js): PlanField[] {
  const required = new Set(Array.isArray(js.required) ? (js.required as string[]) : []);
  const props = isObj(js.properties) ? js.properties : {};
  return Object.entries(props).flatMap(([name, p]) => {
    if (!isObj(p)) return [];
    const t = typeOf(p);
    const field: PlanField = { name, type: t.type, ...constraintsOf(p, t.type, t.of) };
    if (t.of !== undefined) field.of = t.of;
    if (required.has(name)) field.required = true;
    return [field];
  });
}

const fieldsOfRegistry = (v: unknown): PlanField[] => {
  const f = isObj(v) ? v.fields : undefined;
  return Array.isArray(f) ? (f as PlanField[]) : [];
};

/** A compiled plan as it is, any other source compiled with `loadPlan`. */
export const toPlan = (plan: Plan | PlanSource): Plan => (isCompiled(plan) ? plan : loadPlan(plan));

/**
 * Compiles a plan: the document of `GET /schemas/bundle` (`format=jsonschema` or `registry`), a
 * saved `GET /schemas` list, or the path of a file holding either. Throws on anything else.
 */
export function loadPlan(source: PlanSource): Plan {
  const doc: unknown =
    typeof source === "string" ? JSON.parse(readFileSync(source, "utf8")) : source;
  const plan: Plan = { events: new Map(), aliases: new Map() };
  const add = (name: string, fields: PlanField[], aliases: unknown) => {
    plan.events.set(name, fields);
    if (!Array.isArray(aliases)) return;
    for (const a of aliases) if (typeof a === "string") plan.aliases.set(a, name);
  };
  if (Array.isArray(doc)) {
    // shortcut: a saved GET /schemas list is read as is (active rows, last one per name), not resolved per property
    for (const r of doc) {
      if (!isObj(r) || typeof r.eventName !== "string") continue;
      if (r.status !== undefined && r.status !== "active") continue;
      if (r.eventName === "traits") plan.traits = fieldsOfRegistry(r.jsonSchema);
      else add(r.eventName, fieldsOfRegistry(r.jsonSchema), undefined);
    }
    return plan;
  }
  if (!isObj(doc))
    throw new TypeError("plan: expected a schema bundle document or a saved GET /schemas list");
  if (typeof doc["x-bv-etag"] === "string") plan.etag = doc["x-bv-etag"];
  if (isObj(doc.$defs)) {
    for (const [name, d] of Object.entries(doc.$defs))
      if (isObj(d)) add(name, fieldsOfSchema(d), d["x-bv-aliases"]);
    if (isObj(doc["x-bv-traits"])) plan.traits = fieldsOfSchema(doc["x-bv-traits"]);
  } else if (isObj(doc.events)) {
    for (const [name, d] of Object.entries(doc.events))
      add(name, fieldsOfRegistry(d), isObj(d) ? d["x-bv-aliases"] : undefined);
    if (doc.traits) plan.traits = fieldsOfRegistry(doc.traits);
  } else throw new TypeError("plan: neither $defs nor events: not a schema bundle");
  return plan;
}

// ------------------------------------------------------------------------------------- validation

/** Checks `attrs` against `fields` strictly (an unlisted attribute is an issue), like the edge. */
export function validateFields(fields: PlanField[], attrs: Record<string, unknown>): PlanIssue[] {
  const out: PlanIssue[] = [];
  object(fields, attrs, "$", 1, out);
  return out;
}

/**
 * The issues the edge would report for event `name` with `props` under `plan`. An event the plan
 * does not list is one `unknown_event` issue at `$`; `identify` and `traits` are checked against
 * the trait plan when there is one and are free-form otherwise.
 */
export function validateEvent(
  plan: Plan | PlanSource,
  name: string,
  props: Record<string, unknown> = {},
): PlanIssue[] {
  const p = toPlan(plan);
  if (name === "identify" || name === "traits")
    return p.traits ? validateFields(p.traits, props) : [];
  const fields = p.events.get(p.aliases.get(name) ?? name);
  return fields ? validateFields(fields, props) : [{ path: "$", rule: "unknown_event" }];
}

function object(
  fields: PlanField[],
  m: Record<string, unknown>,
  path: string,
  depth: number,
  out: PlanIssue[],
) {
  if (depth > MAX_DEPTH) {
    out.push({ path, rule: "max_depth" });
    return;
  }
  const known = new Set<string>();
  for (const f of fields) {
    known.add(f.name);
    const p = `${path}.${f.name}`;
    const v = m[f.name];
    if (v === undefined || v === null) {
      if (f.required) out.push({ path: p, rule: "required" });
      continue;
    }
    const n = out.length;
    check(f, v, p, depth, out);
    if (out.length === n) constrain(f, f.type, f.of, v, p, out); // a value of the wrong type reports the type only
  }
  for (const k of Object.keys(m)) {
    // top-level `$` attributes are system attributes the edge writes ($original_name) or link traits
    if (depth === 1 && k.startsWith("$")) continue;
    if (!known.has(k)) out.push({ path: `${path}.${k}`, rule: "unregistered_field" });
  }
}

const strLen = (s: string) => [...s].length;

/** Go's time.RFC3339Nano: a date and time with a zone, every part in range. */
function isTimestamp(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/.exec(
    s,
  );
  if (!m) return false;
  const [y, mo, d, h, mi, se] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i]));
  const day = new Date(Date.UTC(y ?? 0, (mo ?? 1) - 1, d ?? 1));
  const real = day.getUTCMonth() === (mo ?? 1) - 1 && day.getUTCDate() === d;
  const zone = m[9] === undefined || (Number(m[9]) < 24 && Number(m[10]) < 60);
  return real && (h ?? 0) < 24 && (mi ?? 0) < 60 && (se ?? 0) < 60 && zone;
}

function moneyReason(v: unknown): string {
  if (!isObj(v)) return "not_object";
  if (Object.keys(v).some((k) => k !== "amount" && k !== "currency")) return "extra_keys";
  const a = v.amount;
  if (typeof a === "string") {
    if (!DECIMAL.test(a)) return "amount_not_decimal";
    const whole = (a.replace(/^-/, "").split(".")[0] ?? "").replace(/^0+/, "");
    if (whole.length > 15) return "amount_too_large";
  } else if (typeof a === "number") {
    if (!Number.isFinite(a)) return "amount_not_decimal";
    if (Math.abs(a) >= MAX_MONEY) return "amount_too_large";
  } else return "amount_not_decimal";
  return typeof v.currency === "string" && CURRENCY.test(v.currency) ? "" : "currency_not_code";
}

/** `type:units` (EV-54): `{amount, unit}` with a decimal amount and a unit code of the registered shape. */
function unitsReason(v: unknown): string {
  if (!isObj(v)) return "not_object";
  if (Object.keys(v).some((k) => k !== "amount" && k !== "unit")) return "extra_keys";
  const a = v.amount;
  if (typeof a === "string") {
    if (!DECIMAL.test(a)) return "amount_not_decimal";
    const whole = (a.replace(/^-/, "").split(".")[0] ?? "").replace(/^0+/, "");
    if (whole.length > MAX_UNITS_DIGITS) return "amount_too_large";
  } else if (typeof a === "number") {
    if (!Number.isFinite(a)) return "amount_not_decimal";
    if (Math.abs(a) >= 10 ** MAX_UNITS_DIGITS) return "amount_too_large";
  } else return "amount_not_decimal";
  return typeof v.unit === "string" && UNIT_CODE.test(v.unit) ? "" : "unit_not_code";
}

function quantityReason(v: unknown, of: unknown): string {
  if (!isObj(v)) return "not_object";
  if (Object.keys(v).length !== 2 || !("value" in v) || !("unit" in v)) return "extra_keys";
  const x = v.value;
  if (typeof x === "number") {
    if (!Number.isFinite(x)) return "value_invalid";
  } else if (typeof x !== "string" || !DECIMAL.test(x)) return "value_invalid";
  const dim = typeof v.unit === "string" ? UNIT_DIM.get(v.unit) : undefined;
  if (dim === undefined) return "unit_unknown";
  const dims = Array.isArray(of) ? (of as string[]) : [];
  return dims.length > 0 && !dims.includes(dim) ? "wrong_dimension" : "";
}

/** An absolute http or https URL with a host, no userinfo, no whitespace or control characters. */
function isUrl(s: string): boolean {
  if (strLen(s) > MAX_URL) return false;
  for (const c of s) {
    const n = c.codePointAt(0) ?? 0;
    if (n <= 0x20 || n === 0x7f) return false;
  }
  const m = /^https?:\/\//i.exec(s);
  if (!m) return false;
  const rest = s.slice(m[0].length);
  const cut = rest.search(/[/?#]/);
  const auth = cut >= 0 ? rest.slice(0, cut) : rest;
  if (auth === "" || auth.includes("@")) return false;
  let host: string;
  let port: string;
  if (auth.startsWith("[")) {
    const end = auth.indexOf("]");
    if (end < 0) return false;
    host = auth.slice(1, end);
    port = auth.slice(end + 1);
    if (port !== "") {
      if (!port.startsWith(":")) return false;
      port = port.slice(1);
    }
  } else {
    const i = auth.lastIndexOf(":");
    host = i >= 0 ? auth.slice(0, i) : auth;
    port = i >= 0 ? auth.slice(i + 1) : "";
  }
  return host !== "" && port.length <= 5 && /^[0-9]*$/.test(port);
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string";

function check(t: Typed, v: unknown, path: string, depth: number, out: PlanIssue[]) {
  let ok = true;
  switch (t.type) {
    case "string":
      ok = isStr(v);
      break;
    case "int":
      ok = isNum(v) && Number.isInteger(v);
      break;
    case "float":
      ok = isNum(v);
      break;
    case "bool":
      ok = typeof v === "boolean";
      break;
    case "decimal":
      ok = isStr(v) && DECIMAL.test(v);
      break;
    case "timestamp":
      ok = isStr(v) && isTimestamp(v);
      break;
    case "taxonomy_ref":
      ok = isStr(v) && TAXONOMY.test(v);
      break;
    case "money": {
      const reason = moneyReason(v);
      if (reason) out.push({ path, rule: "type:money", reason });
      return;
    }
    case "units": {
      const reason = unitsReason(v);
      if (reason) out.push({ path, rule: "type:units", reason });
      return;
    }
    case "quantity": {
      const reason = quantityReason(v, t.of);
      if (reason) out.push({ path, rule: "type:quantity", reason });
      return;
    }
    case "duration":
      ok = isNum(v) && v >= 0;
      break;
    case "percent":
      ok = isNum(v) && v >= 0 && v <= 100;
      break;
    case "country":
      ok = isStr(v) && COUNTRY_SET.has(v);
      break;
    case "url":
      ok = isStr(v) && isUrl(v);
      break;
    case "item_ref":
      ok = isStr(v) && strLen(v) >= 1 && strLen(v) <= MAX_ITEM_REF;
      break;
    case "enum":
      ok = isStr(v) && Array.isArray(t.of) && t.of.includes(v);
      break;
    case "array": {
      if (!Array.isArray(v)) {
        out.push({ path, rule: "type:array" });
        return;
      }
      if (depth + 1 > MAX_DEPTH) {
        out.push({ path, rule: "max_depth" });
        return;
      }
      const inner = t.of as Partial<Typed> | undefined;
      if (!inner?.type) return; // a malformed entry: nothing to check against
      const el = inner as Typed;
      v.forEach((x, i) => {
        check(el, x, `${path}[${i}]`, depth + 1, out);
      });
      return;
    }
    case "object": {
      if (!isObj(v)) {
        out.push({ path, rule: "type:object" });
        return;
      }
      object(Array.isArray(t.of) ? (t.of as PlanField[]) : [], v, path, depth + 1, out);
      return;
    }
  }
  if (!ok) out.push({ path, rule: `type:${t.type}` });
}

/** Compares a number or decimal string with a bound: -1, 0 or 1. Decimal strings compare exactly. */
function cmpBound(v: unknown, bound: number): number {
  const sign = (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0);
  if (!isStr(v)) return sign(isNum(v) ? v : 0, bound);
  const b = String(bound);
  const [x, y] = [scaled(v), /[eE]/.test(b) ? undefined : scaled(b)];
  if (x && y) {
    const s = Math.max(x[1], y[1]);
    return sign(Number(x[0] * 10n ** BigInt(s - x[1]) - y[0] * 10n ** BigInt(s - y[1])), 0);
  }
  const f = Number.parseFloat(v);
  return Number.isNaN(f) ? 0 : sign(f, bound);
}

/** A decimal string as [its digits as an integer, how many of them are decimals]. */
function scaled(s: string): [bigint, number] | undefined {
  const m = /^(-?)([0-9]+)(?:\.([0-9]+))?$/.exec(s);
  if (!m) return undefined;
  const frac = m[3] ?? "";
  return [BigInt(`${m[1]}${m[2]}${frac}`), frac.length];
}

const patterns = new Map<string, RegExp | null>();

/** The compiled pattern; null when it is too long or does not compile (the edge skips those too). */
function patternRE(p: string): RegExp | null {
  const hit = patterns.get(p);
  if (hit !== undefined) return hit;
  let re: RegExp | null = null;
  if (strLen(p) <= MAX_PATTERN) {
    for (const flags of ["u", ""]) {
      try {
        re = new RegExp(p, flags); // shortcut: RE2 and JavaScript differ at the edges; upgrade if a vector shows one
        break;
      } catch {
        // try the next flag set
      }
    }
  }
  patterns.set(p, re);
  return re;
}

/** The constraints of a field whose value already has the right type. */
function constrain(
  c: Constraints,
  type: string,
  of: unknown,
  v: unknown,
  path: string,
  out: PlanIssue[],
) {
  const add = (rule: string) => out.push({ path, rule });
  if (type === "int" || type === "float" || type === "decimal") {
    if (c.min !== undefined && cmpBound(v, c.min) < 0) add("minimum");
    if (c.max !== undefined && cmpBound(v, c.max) > 0) add("maximum");
  } else if (type === "string") {
    const s = isStr(v) ? v : "";
    if (c.minLength !== undefined && strLen(s) < c.minLength) add("min_length");
    if (c.maxLength !== undefined && strLen(s) > c.maxLength) add("max_length");
    const re = c.pattern ? patternRE(c.pattern) : null;
    if (re && !re.test(s)) add("pattern");
  } else if (type === "array") {
    const items = Array.isArray(v) ? v : [];
    if (c.minItems !== undefined && items.length < c.minItems) add("min_items");
    if (c.maxItems !== undefined && items.length > c.maxItems) add("max_items");
    const inner = of as Partial<Typed> | undefined;
    const each = c.each;
    if (each && inner?.type) {
      const elementType = inner.type;
      items.forEach((x, i) => {
        constrain(each, elementType, inner.of, x, `${path}[${i}]`, out);
      });
    }
  }
}
