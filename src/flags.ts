/**
 * Server-side flag evaluation (FLG-6): the property's ruleset is fetched once, kept current over
 * Server-Sent Events (or polling) and evaluated in-process, so a decision costs no network call.
 * The evaluator mirrors engine/crates/experiment and the browser SDK (same hash, same vectors).
 */
import { ROUTES } from "./routes.gen.js";

export type FlagValueType = "string" | "boolean" | "number" | "json";
export interface Variant {
  key: string;
  weight: number;
  /** Typed payload; absent = the variant key. */
  value?: unknown;
}
export interface Condition {
  /** `audience`, `environment`, `subject`, `trait.<name>` or `preference.<key>` */
  attr: string;
  op: string;
  value?: unknown;
}
export interface Rule {
  id?: string;
  conditions?: Condition[];
  variant?: string;
  rollout_pct?: number;
}
/** Flags ruleset v2 (docs/flags.md); mirrors engine/crates/experiment `Flag`. */
export interface Flag {
  key: string;
  enabled: boolean;
  default_variant: string;
  variants: Variant[];
  audience?: string | null;
  rollout_pct?: number;
  type?: FlagValueType;
  rules?: Rule[];
  environments?: string[] | null;
  start_at?: string | null;
  end_at?: string | null;
  /**
   * Exposure epoch (AJ-83): raised each time an experiment on the flag starts or resumes. It is part
   * of the exposure memory's key, so a new epoch sends each exposure again. Absent: 0.
   */
  epoch?: number;
  /**
   * `personalization` (default) or `necessary` (AJ-67): an operational flag, evaluated without the
   * personalization purpose; it cannot target by audience or prediction score.
   */
  purpose?: "personalization" | "necessary";
  /** What the bucket is hashed on (AJ-68): `subject` (default), `first_seen_id` or `group:<kind>`. */
  bucket_by?: string;
  /**
   * The flags SDK level this flag needs (AJ-73), set by the edge when a rule uses a level 3
   * operator or the flag buckets by group. An SDK below it serves the default; see `FLAGS_SDK_LEVEL`.
   */
  min_sdk?: number;
  /**
   * Flags that must serve the listed variant to the same subject before this flag's rules run
   * (AJ-74); otherwise the default, no exposure. Needs the whole flag set: see `evaluateIn`.
   */
  prerequisites?: Prerequisite[];
  /** The slice of an exclusion group this flag owns (AJ-74). */
  exclusion?: Exclusion;
}
/** A flag a prerequisite names (AJ-74): `prerequisites: [{ flag, variant }]`, at most 5. */
export interface Prerequisite {
  flag: string;
  variant: string;
}
/**
 * The slice of an exclusion group the flag owns (AJ-74): a subject whose
 * `bucket("layer", group, bucket id) * 100` is outside [lo, hi) gets the default, no exposure.
 */
export interface Exclusion {
  group: string;
  lo: number;
  hi: number;
}
/** How many flags deep a chain of prerequisites is followed; a longer chain counts as not met. */
export const MAX_PREREQUISITE_DEPTH = 5;
/** The flags a prerequisite can name: a document's map, a Map or the list of the document. */
export type FlagSet = Record<string, Flag> | ReadonlyMap<string, Flag> | readonly Flag[];
const findFlag = (flags: FlagSet | undefined, key: string): Flag | undefined => {
  if (!flags) return undefined;
  if (flags instanceof Map) return flags.get(key);
  if (Array.isArray(flags)) return (flags as readonly Flag[]).find((f) => f.key === key);
  return (flags as Record<string, Flag>)[key];
};
/**
 * The flags SDK level of this evaluator: 3 = group bucketing, `semver_*`, `before` and `after`;
 * 4 = `prerequisites` and `exclusion`.
 */
export const FLAGS_SDK_LEVEL = 4;
export interface Decision {
  variant: string;
  value?: unknown;
  /** True only for a random assignment: one `$exposure` event is due. */
  exposure: boolean;
  /**
   * What decided (AJ-71): the matched rule's `id` (`rule_<n>` for a rule saved without one, n
   * counting from 0) or `fallthrough`; absent when the default was served before any rule applied.
   * Sent in `$exposure` as `rule_id`.
   */
  rule_id?: string;
  /** The flag key and why this variant was served (set by the client's flagDecision). */
  key?: string;
  reason?:
    | "evaluated"
    | "default"
    | "no_consent"
    | "no_subject"
    | "disabled"
    | "audience"
    | "rollout"
    | "unknown_flag";
}
export interface EvalContext {
  /** Account id once known (sticky across devices), else the anonymous id. */
  subject?: string | undefined;
  /** Whether the personalization purpose is granted. */
  personalization: boolean;
  segments?: string[] | undefined;
  traits?: Record<string, unknown> | undefined;
  environment?: string | undefined;
  /** Unix ms for the schedule check; omitted = skip it. */
  now?: number | undefined;
  /** Stated preferences for `preference.<key>` conditions (AJ-69). */
  preferences?: Record<string, unknown> | undefined;
  /** The id a flag with `bucket_by` other than `subject` is hashed on (AJ-68); empty = `subject`. */
  bucket_id?: string | undefined;
  /**
   * The person's group id per group kind (AJ-70): what a `bucket_by: "group:<kind>"` flag is
   * hashed on. A kind with no id has no bucket: the flag serves its default, no exposure.
   */
  groups?: Record<string, string> | undefined;
}

const MASK = (1n << 64n) - 1n;
const enc = new TextEncoder();

/** FNV-1a 64, identical to engine/crates/experiment `bucket`. */
export function bucket(salt: string, flag: string, subject: string): number {
  let h = 0xcbf29ce484222325n;
  for (const p of [salt, flag, subject]) {
    for (const b of [...enc.encode(p), 0xff]) h = ((h ^ BigInt(b)) * 0x100000001b3n) & MASK;
  }
  return Number(h >> 11n) / 2 ** 53;
}

const variantValue = (f: Flag, key: string): unknown =>
  f.variants.find((v) => v.key === key)?.value ?? key;

/**
 * `3.10.0`, `v3.2`, `1.2.3-rc.1+b5`: up to three dot-separated integers after an optional `v`, any
 * `-pre` or `+build` suffix ignored, missing parts 0. Anything else is not a version (null).
 */
export function parseSemver(s: unknown): [number, number, number] | null {
  if (typeof s !== "string") return null;
  const core = (s.replace(/^[vV]/, "").split(/[-+]/, 1)[0] ?? "").split(".");
  if (core.length > 3 || !core.every((p) => /^\d+$/.test(p))) return null;
  const n = core.map(Number);
  if (!n.every(Number.isSafeInteger)) return null;
  return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0];
}

function compareSemver(a: unknown, b: unknown): number | null {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++)
    if (x[i] !== y[i]) return (x[i] as number) < (y[i] as number) ? -1 : 1;
  return 0;
}

const RELATIVE = /^([+-])(\d+)([smhdw])$/;
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;
const UNIT_MS = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 } as const;

/**
 * A time as Unix ms: an RFC 3339 string or a number of ms. A condition's value may also be a
 * relative offset (`-30d`, `+2h`), resolved against `now`: without `now` it matches nothing.
 */
function timeMs(v: unknown, now: number | undefined, relative: boolean): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const r = relative ? RELATIVE.exec(v) : null;
  if (r) {
    if (now === undefined) return null;
    const ms = Number(r[2]) * UNIT_MS[r[3] as keyof typeof UNIT_MS];
    return now + (r[1] === "-" ? -ms : ms);
  }
  if (!RFC3339.test(v)) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

/** One targeting condition; a missing attribute only satisfies the negative operators. */
export function matches(c: Condition, ctx: EvalContext): boolean {
  let actual: unknown;
  if (c.attr === "audience") actual = ctx.segments ?? [];
  else if (c.attr === "environment") actual = ctx.environment;
  else if (c.attr === "subject") actual = ctx.subject ?? "";
  else if (c.attr.startsWith("trait.")) actual = ctx.traits?.[c.attr.slice(6)];
  else if (c.attr.startsWith("preference.")) actual = ctx.preferences?.[c.attr.slice(11)];
  const missing = actual === undefined || actual === null;
  const list = Array.isArray(c.value) ? c.value : [c.value];
  const anyIn = (a: unknown) =>
    Array.isArray(a) ? a.some((x) => list.includes(x)) : list.includes(a);
  const cmp = (a: unknown): number | null => {
    const w = c.value;
    if (typeof a === "number" && typeof w === "number") return a === w ? 0 : a < w ? -1 : 1;
    if (typeof a === "string" && typeof w === "string") return a === w ? 0 : a < w ? -1 : 1;
    return null;
  };
  switch (c.op) {
    case "exists":
    case "known":
      return !missing;
    case "not_exists":
    case "unknown":
      return missing;
    case "not_in":
    case "neq":
      return missing || !anyIn(actual);
  }
  if (missing) return false;
  const o = cmp(actual);
  switch (c.op) {
    case "semver_gte":
    case "semver_lt":
    case "semver_eq": {
      const s = compareSemver(actual, c.value);
      if (s === null) return false;
      return c.op === "semver_gte" ? s >= 0 : c.op === "semver_lt" ? s < 0 : s === 0;
    }
    case "before":
    case "after": {
      const a = timeMs(actual, ctx.now, false);
      const w = timeMs(c.value, ctx.now, true);
      if (a === null || w === null) return false;
      return c.op === "before" ? a < w : a > w;
    }
    case "in":
    case "eq":
      return anyIn(actual);
    case "gt":
      return o !== null && o > 0;
    case "gte":
      return o !== null && o >= 0;
    case "lt":
      return o !== null && o < 0;
    case "lte":
      return o !== null && o <= 0;
    case "contains":
      if (typeof actual !== "string") return Array.isArray(actual) && actual.includes(c.value);
      return typeof c.value === "string" && actual.includes(c.value);
    default:
      return false;
  }
}

/**
 * The hash input of a flag: the subject, the stable id of its `bucket_by` or, for `group:<kind>`,
 * the person's group id of that kind: no fallback to the subject, so two people of one group share
 * a variant and a person with no such group is not assigned (AJ-70).
 */
export function bucketIdOf(flag: Flag, ctx: EvalContext): string | undefined {
  const by = flag.bucket_by ?? "subject";
  if (by === "subject") return ctx.subject;
  if (by.startsWith("group:")) return ctx.groups?.[by.slice(6)] || undefined;
  return ctx.bucket_id || ctx.subject;
}

/**
 * Pure local evaluation of ruleset v2; mirrors the engine so server and SDK agree. A flag with
 * `prerequisites` needs `flags` (the document's flags) to find them: without it, or when one is
 * missing, the prerequisite is not met and the flag serves its default (AJ-74).
 */
export function evaluateWith(flag: Flag, ctx: EvalContext, flags?: FlagSet): Decision {
  return evaluateAt(flag, ctx, flags, 0);
}

/** `evaluateWith` for the flag `key` of `flags`; undefined when it is not there (AJ-74). */
export function evaluateIn(flags: FlagSet, key: string, ctx: EvalContext): Decision | undefined {
  const flag = findFlag(flags, key);
  return flag ? evaluateAt(flag, ctx, flags, 0) : undefined;
}

function evaluateAt(
  flag: Flag,
  ctx: EvalContext,
  flags: FlagSet | undefined,
  depth: number,
): Decision {
  const decide = (variant: string, exposure: boolean, rule_id?: string): Decision => ({
    variant,
    value: variantValue(flag, variant),
    exposure,
    ...(rule_id !== undefined && { rule_id }),
  });
  const def = decide(flag.default_variant, false);
  const total = flag.variants.reduce((s, v) => s + v.weight, 0);
  const necessary = flag.purpose === "necessary";
  if (!flag.enabled || total === 0) return def;
  if ((flag.min_sdk ?? 0) > FLAGS_SDK_LEVEL) return def; // written for a newer evaluator
  if (!necessary && (!ctx.personalization || !ctx.subject)) return def;
  const hashId = bucketIdOf(flag, ctx);
  const envs = flag.environments ?? [];
  if (envs.length && !(ctx.environment && envs.includes(ctx.environment))) return def;
  if (ctx.now !== undefined) {
    const start = flag.start_at ? Date.parse(flag.start_at) : Number.NaN;
    const end = flag.end_at ? Date.parse(flag.end_at) : Number.NaN;
    if (ctx.now < start || ctx.now >= end) return def; // NaN compares false: no bound
  }
  const met = (p: Prerequisite): boolean => {
    const other = depth < MAX_PREREQUISITE_DEPTH ? findFlag(flags, p.flag) : undefined;
    // the prerequisite is evaluated for the same context; its own exposure is not recorded
    return !!other && evaluateAt(other, ctx, flags, depth + 1).variant === p.variant;
  };
  if (!(flag.prerequisites ?? []).every(met)) return def;
  if (flag.exclusion) {
    const at = hashId ? bucket("layer", flag.exclusion.group, hashId) * 100 : Number.NaN;
    if (!(at >= flag.exclusion.lo && at < flag.exclusion.hi)) return def;
  }
  const split = (pct: number, rule: string): Decision => {
    if (!hashId || bucket("rollout", flag.key, hashId) * 100 >= Math.min(100, Math.max(0, pct)))
      return def;
    let at = bucket("variant", flag.key, hashId) * total;
    for (const v of flag.variants) {
      if (at < v.weight) return decide(v.key, true, rule);
      at -= v.weight;
    }
    return def;
  };
  for (const [i, r] of (flag.rules ?? []).entries()) {
    if ((r.conditions ?? []).every((c) => matches(c, ctx))) {
      const id = r.id ?? `rule_${i}`;
      return r.variant !== undefined
        ? decide(r.variant, false, id)
        : split(r.rollout_pct ?? 100, id);
    }
  }
  if (flag.audience && !(ctx.segments ?? []).includes(flag.audience)) return def;
  return split(flag.rollout_pct ?? 100, "fallthrough");
}

/**
 * Bucket of a catalog item (MK-37). FNV-1a alone leaves ids that differ in their last characters
 * (sku-1001, sku-1002, ...) in one narrow band of [0, 1), which would put neighbouring items in one
 * arm; the splitmix64 finaliser (as in bv-predict's sample_key) spreads them.
 */
export function itemBucket(salt: string, flag: string, id: string): number {
  let h = 0xcbf29ce484222325n;
  for (const p of [salt, flag, id]) {
    for (const b of [...enc.encode(p), 0xff]) h = ((h ^ BigInt(b)) * 0x100000001b3n) & MASK;
  }
  h = ((h ^ (h >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK;
  h = ((h ^ (h >> 27n)) * 0x94d049bb133111ebn) & MASK;
  h ^= h >> 31n;
  return Number(h >> 11n) / 2 ** 53;
}

/**
 * The variant of one catalog item (MK-37): the flag's weights and rollout hashed on the item id.
 * Item experiments ignore targeting rules, audience, environments and the schedule, so every SDK
 * and the management API agree on the arm of an item without a request. Records no `$exposure`.
 */
export function variantForItem(flag: Flag, itemId: string): string {
  const total = flag.variants.reduce((s, v) => s + v.weight, 0);
  if (!flag.enabled || total === 0 || !itemId) return flag.default_variant;
  const pct = Math.min(100, Math.max(0, flag.rollout_pct ?? 100));
  if (itemBucket("rollout", flag.key, itemId) * 100 >= pct) return flag.default_variant;
  let at = itemBucket("variant", flag.key, itemId) * total;
  for (const v of flag.variants) {
    if (at < v.weight) return v.key;
    at -= v.weight;
  }
  return flag.default_variant;
}

/** v1 signature, kept for callers: no traits, environment or clock. */
export function evaluate(
  flag: Flag,
  subject: string | undefined,
  personalization: boolean,
  segments: string[] = [],
): Decision {
  return evaluateWith(flag, { subject, personalization, segments });
}

/** Incremental Server-Sent Events parser: feed text chunks, get complete events back. */
export class SSEParser {
  #buf = "";
  #event = "";
  #data: string[] = [];
  #id = "";
  push(chunk: string): { event: string; data: string; id: string }[] {
    this.#buf += chunk;
    const out: { event: string; data: string; id: string }[] = [];
    for (let nl = this.#buf.search(/\r?\n/); nl >= 0; nl = this.#buf.search(/\r?\n/)) {
      const line = this.#buf.slice(0, nl);
      this.#buf = this.#buf.slice(nl + (this.#buf[nl] === "\r" ? 2 : 1));
      if (line === "") {
        if (this.#data.length)
          out.push({ event: this.#event || "message", data: this.#data.join("\n"), id: this.#id });
        this.#event = "";
        this.#data = [];
        continue;
      }
      if (line.startsWith(":")) continue;
      const i = line.indexOf(":");
      const field = i < 0 ? line : line.slice(0, i);
      const value = i < 0 ? "" : line.slice(i + 1).replace(/^ /, "");
      if (field === "event") this.#event = value;
      else if (field === "data") this.#data.push(value);
      else if (field === "id") this.#id = value;
    }
    return out;
  }
}

/** Who a decision is for. */
export interface FlagUser {
  /** Preferred: bucketing by account id keeps the variant across devices (FLG-3). */
  accountId?: string | undefined;
  anonymousId?: string | undefined;
  traits?: Record<string, unknown> | undefined;
  /** Audience ids the person is in (`audience` conditions). `flags.resolve(user)` fills them. */
  segments?: string[] | undefined;
  /** Stated preferences for `preference.<key>` conditions. `flags.resolve(user)` fills them. */
  preferences?: Record<string, unknown> | undefined;
  /**
   * The id to bucket on, for any flag (AJ-67): without it the account id, else the anonymous id.
   * A flag with `bucket_by: first_seen_id` hashes on this id when it is set.
   */
  bucketId?: string | undefined;
  /**
   * The person's first seen id (AJ-68), from the server: what `bucket_by: first_seen_id` flags hash
   * on when `bucketId` is not set, so the variant does not change at signup. `flags.resolve(user)`
   * fills it.
   */
  firstSeenId?: string | undefined;
  /**
   * The person's group id per group kind, for flags with `bucket_by: "group:<kind>"` (AJ-70):
   * `{ store: "s_9" }`. Everyone in one group gets the same variant; without an id of the flag's
   * kind the default is served and no exposure is recorded. `flags.resolve(user)` fills the kinds
   * some flag buckets by from the person's group memberships; what the caller passes wins.
   */
  groups?: Record<string, string> | undefined;
  /** This visitor's granted purposes; default: the client's. Flags need `personalization`. */
  consent?: string[] | undefined;
}

/** @deprecated BV-DEP-0010: use the Bivrotha client methods flag, flagValue, flagDecision and flags. Removed in 0.7.0. */
/**
 * How often the usage counters are sent at most (AJ-75).
 * @since unreleased
 */
export const FLAGS_USAGE_FLUSH_MS = 60_000;
/**
 * The most counters one usage request carries.
 * @since unreleased
 */
export const FLAGS_USAGE_MAX_ROWS = 500;

/** @since unreleased */
export interface FlagUsageRow {
  key: string;
  variant: string;
  n: number;
}

/**
 * Counts served decisions per flag and variant, in memory, and sends them to `POST /v1/flags/usage`
 * at most once a minute (AJ-75). The rows hold no subject and no attribute. The first count of a
 * minute starts the timer; a failed send drops that batch (telemetry never throws).
 * @since unreleased
 */
export class FlagUsage {
  #counts = new Map<string, number>();
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly send: (rows: FlagUsageRow[]) => Promise<unknown>,
    private readonly onError?: (e: unknown) => void,
    private readonly everyMs = FLAGS_USAGE_FLUSH_MS,
  ) {}

  count(key: string, variant: string): void {
    const k = `${key}\u0000${variant}`;
    this.#counts.set(k, (this.#counts.get(k) ?? 0) + 1);
    if (!this.#timer) {
      this.#timer = setTimeout(() => void this.flush(), this.everyMs);
      (this.#timer as { unref?: () => void }).unref?.();
    }
  }

  /** Sends what was counted now, FLAGS_USAGE_MAX_ROWS rows a request. */
  async flush(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    const rows = [...this.#counts].map(([k, n]): FlagUsageRow => {
      const [key = "", variant = ""] = k.split("\u0000");
      return { key, variant, n };
    });
    this.#counts.clear();
    for (let i = 0; i < rows.length; i += FLAGS_USAGE_MAX_ROWS) {
      try {
        await this.send(rows.slice(i, i + FLAGS_USAGE_MAX_ROWS));
      } catch (e) {
        this.onError?.(e);
      }
    }
  }

  /** Stops the timer; the counts are kept for a last `flush()`. */
  close(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}

export interface LocalFlagsOptions {
  /** stream (default): SSE updates within seconds; poll: GET every `pollMs`; manual: refresh(). */
  mode?: "stream" | "poll" | "manual";
  pollMs?: number;
  /** Overrides the property environment served in the document. */
  environment?: string;
  /**
   * Send the `$exposure` event of a random assignment (default true), once per flag, variant and
   * bucket id for the life of this object (at most 50 000 keys are remembered). `false` turns
   * exposure events off entirely, including `exposed()`; to control single calls pass
   * `{ exposure: false }` and call `exposed(key, user)` where the variant is shown.
   */
  exposures?: boolean;
  /**
   * Report how often each variant was served (default true; AJ-75): counts per flag and variant, no
   * subject, sent at most once a minute. `false` turns it off.
   * @since unreleased
   */
  usage?: boolean;
  /**
   * The subject lookup behind `resolve(user)` (AJ-69): answers are cached `ttlMs` (default 60 000)
   * and at most `maxEntries` people are kept (default 10 000, the oldest dropped first).
   */
  lookup?: { ttlMs?: number; maxEntries?: number };
  onChange?(flags: Flag[]): void;
  onError?(e: unknown): void;
}

/**
 * What LocalFlags needs from the client; kept narrow so it can be tested alone.
 * @deprecated BV-DEP-0011: use the Bivrotha client methods flag, flagValue, flagDecision and flags. Removed in 0.7.0.
 */
export interface FlagsTransport {
  baseUrl: string;
  headers: Record<string, string>;
  fetch: typeof fetch;
  sleep(ms: number): Promise<void>;
  consented(purpose: string, user: FlagUser): boolean;
  exposure(
    flag: string,
    variant: string,
    user: FlagUser,
    /** `rule_id` and, for a group-bucketed flag, `group_kind` and `group_id` (AJ-71). */
    extra?: Record<string, string>,
  ): Promise<unknown>;
}

/** Per call: `exposure: false` reads a decision without recording that the person saw it. */
export interface FlagCall {
  exposure?: boolean;
}

const EXPOSURE_MEMORY = 50_000;
const LOOKUP_TTL_MS = 60_000;
const LOOKUP_ENTRIES = 10_000;

/** What `GET /v1/flags?subject=` knows about one person (AJ-69). */
interface SubjectDoc {
  segments?: string[];
  traits?: Record<string, unknown>;
  preferences?: Record<string, unknown>;
  bucketId?: string;
  groups?: Record<string, string>;
}

/** @deprecated BV-DEP-0009: use the Bivrotha client methods flag, flagValue, flagDecision and flags. Removed in 0.7.0. */
export class LocalFlags {
  readonly #t: FlagsTransport;
  readonly #o: LocalFlagsOptions;
  #flags = new Map<string, Flag>();
  #env: string | undefined;
  #etag = "";
  #closed = false;
  #abort = new AbortController();
  #timer: ReturnType<typeof setInterval> | undefined;
  #seen = new Map<string, true>();
  #warned = new Set<string>();
  #lookups = new Map<string, { at: number; doc: SubjectDoc }>();
  #inflight = new Map<string, Promise<SubjectDoc | undefined>>();
  readonly #usage: FlagUsage | undefined;
  readonly #ready: Promise<void>;

  constructor(t: FlagsTransport, o: LocalFlagsOptions = {}) {
    this.#t = t;
    this.#o = o;
    this.#usage =
      o.usage === false
        ? undefined
        : new FlagUsage(
            async (counts) => {
              const res = await t.fetch(`${t.baseUrl}${ROUTES.flagsUsage}`, {
                method: "POST",
                headers: { ...t.headers, "content-type": "application/json" },
                body: JSON.stringify({ counts }),
              });
              if (!res.ok) throw new Error(`flags usage: status ${res.status}`);
            },
            (e) => this.#o.onError?.(e),
          );
    this.#ready = this.refresh();
    this.#ready.catch((e) => this.#o.onError?.(e));
    const mode = o.mode ?? "stream";
    if (mode === "stream") void this.#ready.catch(() => {}).then(() => this.#stream());
    if (mode === "poll") {
      this.#timer = setInterval(
        () => this.refresh().catch((e) => this.#o.onError?.(e)),
        Math.max(1000, o.pollMs ?? 30_000),
      );
      (this.#timer as { unref?: () => void }).unref?.();
    }
  }

  /** Resolves once the first document is loaded (rejects if that first fetch fails). */
  ready(): Promise<void> {
    return this.#ready;
  }

  /** Fetches the document now (conditional on the ETag). */
  async refresh(): Promise<void> {
    const res = await this.#t.fetch(`${this.#t.baseUrl}${ROUTES.flags}`, {
      headers: { ...this.#t.headers, ...(this.#etag ? { "if-none-match": this.#etag } : {}) },
    });
    if (res.status === 304) return;
    if (!res.ok) throw new Error(`flags: status ${res.status}`);
    this.#apply((await res.json()) as Doc, res.headers.get("etag") ?? "");
  }

  #apply(doc: Doc, etag: string) {
    this.#flags = new Map((doc.flags ?? []).map((f) => [f.key, f]));
    this.#env = doc.environment;
    this.#etag = etag;
    this.#o.onChange?.([...this.#flags.values()]);
  }

  async #stream() {
    let backoff = 1000;
    const dec = new TextDecoder();
    while (!this.#closed) {
      try {
        const res = await this.#t.fetch(`${this.#t.baseUrl}${ROUTES.flagsStream}`, {
          headers: {
            ...this.#t.headers,
            accept: "text/event-stream",
            ...(this.#etag ? { "last-event-id": this.#etag } : {}),
          },
          signal: this.#abort.signal,
        });
        if (!res.ok || !res.body) throw new Error(`flags stream: status ${res.status}`);
        const p = new SSEParser();
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const ev of p.push(dec.decode(value, { stream: true })))
            if (ev.event === "flags") this.#apply(JSON.parse(ev.data) as Doc, ev.id);
          backoff = 1000; // a healthy stream resets the backoff
        }
      } catch (e) {
        if (this.#closed) return;
        this.#o.onError?.(e);
      }
      if (this.#closed) return;
      // The server closes streams every few minutes on purpose; reconnect with jittered backoff.
      await this.#t.sleep(backoff / 2 + Math.random() * backoff);
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  /**
   * Evaluates `key` locally. Unknown flag: `fallback`; no consent: the flag's default variant. A
   * random assignment sends its `$exposure` unless the call or the object says `exposure: false`.
   */
  evaluate(key: string, user: FlagUser, fallback = "control", o: FlagCall = {}): Decision {
    const flag = this.#flags.get(key);
    if (!flag) return { variant: fallback, value: fallback, exposure: false };
    const d = this.#decide(flag, user);
    this.#usage?.count(key, d.variant);
    if (o.exposure !== false) this.#expose(flag, d, user);
    return d;
  }

  /**
   * Records the exposure of `key` now (AJ-71): the person has just been shown the variant. Pair it
   * with `variant(key, user, fallback, { exposure: false })` or `all(user)` read earlier.
   * Re-evaluates locally and, when the decision is a random assignment, sends one `$exposure` with
   * the same once-per-flag-variant-and-bucket-id rule, consent checks and options as `variant()`.
   * Returns true when an event was sent now.
   */
  exposed(key: string, user: FlagUser): boolean {
    const flag = this.#flags.get(key);
    if (!flag) return false;
    return this.#expose(flag, this.#decide(flag, user), user);
  }

  #decide(flag: Flag, user: FlagUser): Decision {
    const subject = user.bucketId ?? user.accountId ?? user.anonymousId;
    const d = evaluateWith(
      flag,
      {
        subject,
        // a `necessary` flag is served without it (AJ-67)
        personalization: this.#t.consented("personalization", user),
        segments: user.segments,
        traits: user.traits,
        preferences: user.preferences,
        bucket_id: user.bucketId ?? user.firstSeenId,
        groups: user.groups,
        environment: this.#o.environment ?? this.#env,
        now: Date.now(),
      },
      this.#flags, // prerequisites name other flags of the document (AJ-74)
    );
    if ((flag.min_sdk ?? 0) > FLAGS_SDK_LEVEL && !this.#warned.has(flag.key)) {
      this.#warned.add(flag.key);
      this.#o.onError?.(
        new Error(
          `flag "${flag.key}" needs flags SDK level ${flag.min_sdk} and this SDK is level ${FLAGS_SDK_LEVEL}: serving its default variant; update the SDK`,
        ),
      );
    }
    return d;
  }

  /**
   * Learns who a person is to the server (AJ-69): the audiences they are in, the stored traits and
   * prediction scores and the preferences that some rule reads, and their first seen id (AJ-68).
   * One `GET /v1/flags?subject=<accountId ?? anonymousId>` per person per `lookup.ttlMs`, then the
   * cache answers; the result is `user` with those filled in (what the caller passed wins).
   * `variant`, `value` and `all` stay synchronous: call this first and evaluate with its result.
   * Without the personalization purpose, without an id, or when the lookup fails (reported to
   * `onError`) the user comes back unchanged and the flags evaluate with what the caller knows.
   */
  async resolve(user: FlagUser): Promise<FlagUser> {
    const id = user.accountId ?? user.anonymousId;
    if (!id || !this.#t.consented("personalization", user)) return user;
    const doc = await this.#lookup(id);
    if (!doc) return user;
    const merged: FlagUser = { ...user };
    merged.segments ??= doc.segments ?? [];
    merged.traits = { ...doc.traits, ...user.traits };
    merged.preferences = { ...doc.preferences, ...user.preferences };
    merged.firstSeenId ??= doc.bucketId;
    if (doc.groups) merged.groups = { ...doc.groups, ...user.groups };
    return merged;
  }

  #lookup(id: string): Promise<SubjectDoc | undefined> {
    const ttl = this.#o.lookup?.ttlMs ?? LOOKUP_TTL_MS;
    const hit = this.#lookups.get(id);
    if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.doc);
    // one request per person at a time: concurrent callers share it
    let p = this.#inflight.get(id);
    if (!p) {
      p = this.#fetchSubject(id).finally(() => this.#inflight.delete(id));
      this.#inflight.set(id, p);
    }
    return p;
  }

  async #fetchSubject(id: string): Promise<SubjectDoc | undefined> {
    try {
      const res = await this.#t.fetch(
        `${this.#t.baseUrl}${ROUTES.flags}?subject=${encodeURIComponent(id)}`,
        { headers: this.#t.headers },
      );
      if (!res.ok) throw new Error(`flags lookup: status ${res.status}`);
      const doc = (await res.json()) as SubjectDoc;
      this.#lookups.delete(id); // re-insert at the end: eviction drops the least recently filled
      this.#lookups.set(id, { at: Date.now(), doc });
      const max = this.#o.lookup?.maxEntries ?? LOOKUP_ENTRIES;
      while (this.#lookups.size > max) {
        const oldest = this.#lookups.keys().next().value;
        if (oldest === undefined) break;
        this.#lookups.delete(oldest);
      }
      return doc;
    } catch (e) {
      this.#o.onError?.(e);
      return undefined;
    }
  }

  /** Sends a random assignment's exposure once per flag, variant and bucket id; true when sent. */
  #expose(flag: Flag, d: Decision, user: FlagUser): boolean {
    const subject = user.bucketId ?? user.accountId ?? user.anonymousId;
    // the exposure is analytics data: it needs that purpose, whatever the flag's own
    if (
      !d.exposure ||
      !subject ||
      this.#o.exposures === false ||
      !this.#t.consented("analytics", user)
    )
      return false;
    const by = flag.bucket_by ?? "subject";
    // a group flag is hashed on the person's group id of that kind, never on the subject (AJ-70)
    const bucketId =
      by === "subject"
        ? subject
        : by.startsWith("group:")
          ? user.groups?.[by.slice(6)]
          : user.bucketId || user.firstSeenId || subject;
    if (!bucketId) return false;
    const id = `${flag.key}\u0000${d.variant}\u0000${bucketId}\u0000${flag.epoch ?? 0}`;
    if (this.#seen.has(id)) return false;
    this.#seen.set(id, true);
    // Bounded memory: forget the oldest; at worst one duplicate exposure, which readouts dedupe.
    const oldest = this.#seen.keys().next().value;
    if (this.#seen.size > EXPOSURE_MEMORY && oldest !== undefined) this.#seen.delete(oldest);
    const extra: Record<string, string> = {
      ...(d.rule_id !== undefined && { rule_id: d.rule_id }),
      ...(by.startsWith("group:") && { group_kind: by.slice(6), group_id: bucketId }),
    };
    this.#t.exposure(flag.key, d.variant, user, extra).catch((e) => this.#o.onError?.(e));
    return true;
  }

  variant(key: string, user: FlagUser, fallback = "control", o: FlagCall = {}): string {
    return this.evaluate(key, user, fallback, o).variant;
  }

  /**
   * MK-37: the variant of a catalog item from the cached ruleset (item experiments, split design);
   * `fallback` for an unknown flag. Needs no consent: no person is identified.
   */
  variantForItem(key: string, itemId: string, fallback = "control"): string {
    const flag = this.#flags.get(key);
    return flag ? variantForItem(flag, itemId) : fallback;
  }

  /** Typed value (FLG-5); `fallback` when unknown, not consented or of another type. */
  value<T>(key: string, fallback: T, user: FlagUser, o: FlagCall = {}): T {
    if (!this.#flags.has(key)) return fallback;
    const v = this.evaluate(key, user, "control", o).value;
    if (v === undefined || v === null) return fallback;
    const same =
      fallback === null || fallback === undefined
        ? true
        : Array.isArray(fallback)
          ? Array.isArray(v)
          : typeof v === typeof fallback;
    return same ? (v as T) : fallback;
  }

  /**
   * Every flag's decision for one user (e.g. to bootstrap a page). Records no exposures, since
   * nothing was shown yet: call `exposed(key, user)` as each variant is rendered, or pass
   * `{ exposure: true }` to send them all now (the behaviour before AJ-71).
   */
  all(user: FlagUser, o: FlagCall = {}): Record<string, Decision> {
    const exposure = o.exposure ?? false;
    return Object.fromEntries(
      [...this.#flags.keys()].map((k) => [k, this.evaluate(k, user, "control", { exposure })]),
    );
  }

  /** The current ruleset (read-only copy). */
  flags(): Flag[] {
    return [...this.#flags.values()];
  }

  /** Sends the counted decisions now (tests, a process that is going away). */
  flushUsage(): Promise<void> {
    return this.#usage?.flush() ?? Promise.resolve();
  }

  close(): void {
    this.#closed = true;
    this.#abort.abort();
    this.#usage?.close();
    if (this.#timer) clearInterval(this.#timer);
  }
}

interface Doc {
  version?: number;
  environment?: string;
  flags?: Flag[];
}

/** The `GET /v1/flags` body: what a server hands a browser or app as `bootstrap.flags`. */
export interface FlagsDocument {
  flags: Flag[];
  environment?: string;
  traits?: Record<string, unknown>;
}

export interface FlagStoreOptions {
  /** Fetches the flags document; resolves `{flags}`. */
  load(signal?: AbortSignal): Promise<{ flags?: Flag[] }>;
  /** Opens the change stream; resolves a Response whose body is text/event-stream. Optional. */
  stream?: (signal: AbortSignal) => Promise<Response>;
  /** Poll interval when streaming is off or down. Default 30s. 0 disables polling. */
  pollMs?: number;
  onError?: (e: unknown) => void;
  onChange?: (flags: Record<string, Flag>) => void;
}

/** Cached ruleset: loaded once, refreshed by the stream (or polling), evaluated in memory. */
export class FlagStore {
  #flags: Record<string, Flag> | undefined;
  #loading: Promise<Record<string, Flag>> | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #abort: AbortController | undefined;
  #closed = false;

  constructor(private readonly o: FlagStoreOptions) {}

  /** Current ruleset; the first call loads it and starts live updates. */
  async get(): Promise<Record<string, Flag>> {
    if (this.#flags) return this.#flags;
    this.#loading ??= this.#refresh()
      .then((f) => {
        this.#live();
        return f;
      })
      .finally(() => {
        this.#loading = undefined;
      });
    return this.#loading;
  }

  /** MK-37: the variant of a catalog item (see `variantForItem`); loads the ruleset on first use. */
  async variantForItem(key: string, itemId: string, fallback = "control"): Promise<string> {
    const flag = (await this.get())[key];
    return flag ? variantForItem(flag, itemId) : fallback;
  }

  /** The ruleset if it is already loaded, else undefined (no request). */
  peek(): Record<string, Flag> | undefined {
    return this.#flags;
  }

  /** Replace the ruleset (tests, bootstrapping from a file). */
  set(flags: Flag[]): void {
    this.#flags = Object.fromEntries(flags.map((f) => [f.key, f]));
    this.o.onChange?.(this.#flags);
  }

  async #refresh(): Promise<Record<string, Flag>> {
    const doc = await this.o.load();
    this.set(doc.flags ?? []);
    return this.#flags ?? {};
  }

  #live(): void {
    if (this.#closed || this.#timer || this.#abort) return;
    if (this.o.stream) void this.#streamLoop();
    else this.#poll();
  }

  #poll(): void {
    const ms = this.o.pollMs ?? 30_000;
    if (!ms || this.#timer || this.#closed) return;
    this.#timer = setInterval(() => {
      this.#refresh().catch((e) => this.o.onError?.(e));
    }, ms);
    (this.#timer as { unref?: () => void }).unref?.();
  }

  async #streamLoop(): Promise<void> {
    const stream = this.o.stream;
    if (!stream) return;
    this.#abort = new AbortController();
    try {
      const res = await stream(this.#abort.signal);
      if (!res.ok || !res.body) throw new Error(`flags stream: status ${res.status}`);
      for await (const data of sseData(res.body)) {
        const doc = JSON.parse(data) as { flags?: Flag[] };
        if (Array.isArray(doc.flags)) this.set(doc.flags);
      }
    } catch (e) {
      if (!this.#closed) this.o.onError?.(e);
    }
    // Stream ended or failed: fall back to polling so the cache never goes stale.
    this.#abort = undefined;
    if (!this.#closed) this.#poll();
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#abort?.abort();
  }
}

/** Yields the `data:` payload of each server-sent event. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const dec = new TextDecoder();
  const reader = body.getReader();
  let buf = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (line === "") {
          if (data.length) yield data.join("\n");
          data = [];
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        }
        nl = buf.indexOf("\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}
