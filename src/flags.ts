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
   * `personalization` (default) or `necessary` (AJ-67): an operational flag, evaluated without the
   * personalization purpose; it cannot target by audience or prediction score.
   */
  purpose?: "personalization" | "necessary";
  /** What the bucket is hashed on (AJ-68): `subject` (default), `first_seen_id` or `group:<kind>`. */
  bucket_by?: string;
}
export interface Decision {
  variant: string;
  value?: unknown;
  /** True only for a random assignment: one `$exposure` event is due. */
  exposure: boolean;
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
      return !missing;
    case "not_exists":
      return missing;
    case "not_in":
    case "neq":
      return missing || !anyIn(actual);
  }
  if (missing) return false;
  const o = cmp(actual);
  switch (c.op) {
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

/** Pure local evaluation of ruleset v2; mirrors the engine so server and SDK agree. */
export function evaluateWith(flag: Flag, ctx: EvalContext): Decision {
  const decide = (variant: string, exposure: boolean): Decision => ({
    variant,
    value: variantValue(flag, variant),
    exposure,
  });
  const def = decide(flag.default_variant, false);
  const total = flag.variants.reduce((s, v) => s + v.weight, 0);
  const necessary = flag.purpose === "necessary";
  if (!flag.enabled || total === 0) return def;
  if (!necessary && (!ctx.personalization || !ctx.subject)) return def;
  // The hash input: the subject, or the stable id of the flag's bucket_by.
  const hashId =
    (flag.bucket_by ?? "subject") === "subject" ? ctx.subject : ctx.bucket_id || ctx.subject;
  const envs = flag.environments ?? [];
  if (envs.length && !(ctx.environment && envs.includes(ctx.environment))) return def;
  if (ctx.now !== undefined) {
    const start = flag.start_at ? Date.parse(flag.start_at) : Number.NaN;
    const end = flag.end_at ? Date.parse(flag.end_at) : Number.NaN;
    if (ctx.now < start || ctx.now >= end) return def; // NaN compares false: no bound
  }
  const split = (pct: number): Decision => {
    if (!hashId || bucket("rollout", flag.key, hashId) * 100 >= Math.min(100, Math.max(0, pct)))
      return def;
    let at = bucket("variant", flag.key, hashId) * total;
    for (const v of flag.variants) {
      if (at < v.weight) return decide(v.key, true);
      at -= v.weight;
    }
    return def;
  };
  for (const r of flag.rules ?? []) {
    if ((r.conditions ?? []).every((c) => matches(c, ctx)))
      return r.variant !== undefined ? decide(r.variant, false) : split(r.rollout_pct ?? 100);
  }
  if (flag.audience && !(ctx.segments ?? []).includes(flag.audience)) return def;
  return split(flag.rollout_pct ?? 100);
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
  /** This visitor's granted purposes; default: the client's. Flags need `personalization`. */
  consent?: string[] | undefined;
}

export interface LocalFlagsOptions {
  /** stream (default): SSE updates within seconds; poll: GET every `pollMs`; manual: refresh(). */
  mode?: "stream" | "poll" | "manual";
  pollMs?: number;
  /** Overrides the property environment served in the document. */
  environment?: string;
  /** Send one `$exposure` event per subject and flag on random assignment (default true). */
  exposures?: boolean;
  /**
   * The subject lookup behind `resolve(user)` (AJ-69): answers are cached `ttlMs` (default 60 000)
   * and at most `maxEntries` people are kept (default 10 000, the oldest dropped first).
   */
  lookup?: { ttlMs?: number; maxEntries?: number };
  onChange?(flags: Flag[]): void;
  onError?(e: unknown): void;
}

/** What LocalFlags needs from the client; kept narrow so it can be tested alone. */
export interface FlagsTransport {
  baseUrl: string;
  headers: Record<string, string>;
  fetch: typeof fetch;
  sleep(ms: number): Promise<void>;
  consented(purpose: string, user: FlagUser): boolean;
  exposure(flag: string, variant: string, user: FlagUser): Promise<unknown>;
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
}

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
  #lookups = new Map<string, { at: number; doc: SubjectDoc }>();
  #inflight = new Map<string, Promise<SubjectDoc | undefined>>();
  readonly #ready: Promise<void>;

  constructor(t: FlagsTransport, o: LocalFlagsOptions = {}) {
    this.#t = t;
    this.#o = o;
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

  /** Evaluates `key` locally. Unknown flag: `fallback`; no consent: the flag's default variant. */
  evaluate(key: string, user: FlagUser, fallback = "control"): Decision {
    const flag = this.#flags.get(key);
    const subject = user.bucketId ?? user.accountId ?? user.anonymousId;
    if (!flag) return { variant: fallback, value: fallback, exposure: false };
    const d = evaluateWith(flag, {
      subject,
      // a `necessary` flag is served without it (AJ-67)
      personalization: this.#t.consented("personalization", user),
      segments: user.segments,
      traits: user.traits,
      preferences: user.preferences,
      bucket_id: user.bucketId ?? user.firstSeenId,
      environment: this.#o.environment ?? this.#env,
      now: Date.now(),
    });
    // the exposure is analytics data: it needs that purpose, whatever the flag's own
    if (
      d.exposure &&
      subject &&
      this.#o.exposures !== false &&
      this.#t.consented("analytics", user)
    )
      this.#expose(key, d.variant, subject, user);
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

  #expose(key: string, variant: string, subject: string, user: FlagUser) {
    const id = `${key}\u0000${variant}\u0000${subject}`;
    if (this.#seen.has(id)) return;
    this.#seen.set(id, true);
    // Bounded memory: forget the oldest; at worst one duplicate exposure, which readouts dedupe.
    const oldest = this.#seen.keys().next().value;
    if (this.#seen.size > EXPOSURE_MEMORY && oldest !== undefined) this.#seen.delete(oldest);
    this.#t.exposure(key, variant, user).catch((e) => this.#o.onError?.(e));
  }

  variant(key: string, user: FlagUser, fallback = "control"): string {
    return this.evaluate(key, user, fallback).variant;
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
  value<T>(key: string, fallback: T, user: FlagUser): T {
    if (!this.#flags.has(key)) return fallback;
    const v = this.evaluate(key, user).value;
    if (v === undefined || v === null) return fallback;
    const same =
      fallback === null || fallback === undefined
        ? true
        : Array.isArray(fallback)
          ? Array.isArray(v)
          : typeof v === typeof fallback;
    return same ? (v as T) : fallback;
  }

  /** Every flag's decision for one user (e.g. to bootstrap a page). Records exposures. */
  all(user: FlagUser): Record<string, Decision> {
    return Object.fromEntries([...this.#flags.keys()].map((k) => [k, this.evaluate(k, user)]));
  }

  /** The current ruleset (read-only copy). */
  flags(): Flag[] {
    return [...this.#flags.values()];
  }

  close(): void {
    this.#closed = true;
    this.#abort.abort();
    if (this.#timer) clearInterval(this.#timer);
  }
}

interface Doc {
  version?: number;
  environment?: string;
  flags?: Flag[];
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
