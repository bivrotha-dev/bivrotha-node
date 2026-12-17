import { admits, type RemoteConfig, redact } from "./config.js";
import { BivrothaError, type FieldError } from "./errors.js";
import { type Decision, evaluate, type Flag, FlagStore } from "./flags.js";
import { type Purpose, type PurposeName, purposeName, purposeWire } from "./purposes.js";
export { signWebhook, verifyWebhook, WEBHOOK_SIGNATURE_HEADER } from "./webhook.js";
export { BivrothaError, type FieldError };
export { PURPOSES, type Purpose, type PurposeName, purposeName, purposeWire } from "./purposes.js";
export { bucket, evaluate, type Decision, type Flag, type Variant } from "./flags.js";
export type { RemoteConfig } from "./config.js";

export const SDK_VERSION = "0.2.0";

export type Props = Record<string, unknown>;
/** Event name to its properties. Generate it from the tracking plan (`net schemas types`) or write it. */
export type EventMap = Record<string, Props>;

export type Region = "us" | "eu" | "uk" | "apac";
export const REGION_ENDPOINTS: Record<Region, string> = {
  us: "https://edge.bivrotha.com",
  eu: "https://edge.eu.bivrotha.com",
  uk: "https://edge.uk.bivrotha.com",
  apac: "https://edge.apac.bivrotha.com",
};

export interface Identifier {
  kind: "email" | "phone" | "device" | "network_id" | (string & {});
  value: string;
}

export interface Subject {
  accountId?: string;
  anonymousId?: string;
  /** Extra identifiers to link (raw values over TLS; the edge tokenises). */
  identifiers?: Identifier[];
}

/** Per-request context of the end user (NODE-6, EV-7). The IP is used for geo and bot scoring, then dropped. */
export interface Context {
  ip?: string;
  userAgent?: string;
  locale?: string;
  timezone?: string;
  page?: { url?: string; referrer?: string; path?: string; title?: string };
}

export interface Contact {
  email?: string;
  phone?: string;
}

export interface SendOptions {
  purpose?: Purpose;
  context?: Context;
  /** Reference to the consent receipt in your consent tool (CON-5). */
  consentRef?: string;
  /** When it happened; default now. */
  occurredAt?: Date | string;
  /** Your own UUIDv7 event id, for dedupe across your retries. */
  eventId?: string;
}

/** A rule set for runtime validation in development (NODE-7). */
export type TrackingPlan = Record<
  string,
  {
    required?: string[];
    properties?: Record<string, "string" | "number" | "boolean" | "object" | "array" | "any">;
    /** Allow properties not listed. Default true. */
    additional?: boolean;
  }
>;

export interface Logger {
  debug?(msg: string, meta?: unknown): void;
  warn?(msg: string, meta?: unknown): void;
  error?(msg: string, meta?: unknown): void;
}

/** The proto-JSON `event.v1.Envelope` the edge accepts. */
export interface Envelope {
  eventId: string;
  eventName: string;
  schemaVersion: number;
  occurredAt: string;
  subject: { propertyIdScoped: string; accountId?: string; identifiers?: Identifier[] };
  purposes: string[];
  consentRef?: string;
  context?: { pageUrl?: string; referrer?: string; userAgent?: string; locale?: string; timezone?: string; ip?: string };
  attributes: Props;
  provenance: { sdk: string; sdkVersion: string };
}

export interface ClientOptions {
  /** Edge base URL. Default from `region`, else https://edge.bivrotha.com. */
  baseUrl?: string;
  region?: Region;
  /** Static server key. Mutually exclusive with clientId/clientSecret. */
  apiKey?: string;
  /** Set with apiKey to send it as a property secret (X-Bivrotha-* headers) instead of a bearer token. */
  propertyId?: string;
  clientId?: string;
  clientSecret?: string;
  /** Granted purposes. Fail-closed: unset means nothing is sent. Per visitor, use withConsent. */
  consent?: readonly Purpose[];
  /** Per-attempt request timeout. Default 10s. */
  timeoutMs?: number;
  /** Events per batch; reaching it flushes at once. Default 20. 1 sends each event on its own. */
  flushAt?: number;
  /** Flush the queue at least this often. Default 5s. */
  flushIntervalMs?: number;
  /** Queue cap; beyond it new events are dropped and reported to onError. Default 1000. */
  maxQueueSize?: number;
  /** Retries for 408/429/5xx/network errors with full jitter, honouring Retry-After. */
  retry?: { maxRetries?: number; baseMs?: number; maxMs?: number };
  /** @deprecated use retry.maxRetries */
  maxRetries?: number;
  /**
   * An undici dispatcher passed to fetch: keep-alive (`new Agent({ keepAliveTimeout })`) or a proxy
   * (`new ProxyAgent(url)`). Ignored by runtimes whose fetch has no `dispatcher`.
   */
  dispatcher?: unknown;
  logger?: Logger;
  /** Background failures (queued sends, flag refresh). Default: logger.error, else console.error. */
  onError?: (err: unknown, info: { op: string; events?: number }) => void;
  /** Edit or drop (return null) each envelope before it is queued. */
  beforeSend?: (e: Envelope) => Envelope | null | undefined;
  /** Accept every call, send nothing (CI, local dev). Reads return empty results. */
  disabled?: boolean;
  /** Validate track() against this plan. */
  trackingPlan?: TrackingPlan;
  /** "throw" rejects bad events, "warn" logs them. Default "warn" outside NODE_ENV=production, else off. */
  validate?: "throw" | "warn" | false;
  /** Read the property's remote config (sampling, deny lists, kill switch). Default true. */
  remoteConfig?: boolean | { refreshMs?: number };
  /** Local flag evaluation: stream (SSE) updates, else poll every pollMs. */
  flags?: { stream?: boolean; pollMs?: number; bootstrap?: Flag[] };
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** E.164-ish phone and lowercase/trim email. The edge tokenises; we never hash client-side. */
export function normalizeContact(c: Contact): Contact {
  const out: Contact = {};
  if (c.email) out.email = c.email.trim().toLowerCase();
  if (c.phone) {
    const digits = c.phone.replace(/[^\d+]/g, "");
    out.phone = digits.startsWith("+") ? `+${digits.slice(1).replace(/\+/g, "")}` : digits;
  }
  return out;
}

const uuid = () => crypto.randomUUID();
/** The edge requires UUIDv7 event ids. */
export function uuid7(now = Date.now()): string {
  const r = [...crypto.getRandomValues(new Uint8Array(10))].map((x) =>
    x.toString(16).padStart(2, "0"),
  );
  const ts = now.toString(16).padStart(12, "0");
  const variant = (Number.parseInt(r[2] ?? "0", 16) & 0x3f) | 0x80;
  const h = `${ts}7${r[0]?.slice(1)}${r[1]}${variant.toString(16)}${r.slice(3).join("")}`;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const unref = (t: unknown) => (t as { unref?: () => void } | undefined)?.unref?.();
const env = (k: string): string | undefined =>
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k];

/** Problems with props against the plan; empty when valid. */
export function checkEvent(plan: TrackingPlan, event: string, props: Props): string[] {
  const rule = plan[event];
  if (!rule) return [`unknown event "${event}"`];
  const out: string[] = [];
  for (const k of rule.required ?? []) if (props[k] === undefined) out.push(`${k}: required`);
  for (const [k, v] of Object.entries(props)) {
    const t = rule.properties?.[k];
    if (!t) {
      if (rule.additional === false) out.push(`${k}: not in the plan`);
      continue;
    }
    const actual = Array.isArray(v) ? "array" : v === null ? "null" : typeof v;
    if (t !== "any" && v !== undefined && actual !== t) out.push(`${k}: expected ${t}, got ${actual}`);
  }
  return out;
}

/** Shared by a client and every withConsent/forRequest child: one queue, one token, one cache. */
class Core {
  readonly baseUrl: string;
  readonly retry: { maxRetries: number; baseMs: number; maxMs: number };
  readonly flushAt: number;
  readonly validate: "throw" | "warn" | false;
  readonly flags: FlagStore;
  #queue: Envelope[] = [];
  #inflight = new Set<Promise<void>>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #jwt: { token: string; exp: number } | undefined;
  #config: RemoteConfig | undefined;
  #configAt = 0;
  #configLoading: Promise<void> | undefined;
  #closed = false;

  constructor(readonly o: ClientOptions) {
    this.baseUrl = (o.baseUrl ?? REGION_ENDPOINTS[o.region ?? "us"]).replace(/\/+$/, "");
    this.retry = {
      maxRetries: o.retry?.maxRetries ?? o.maxRetries ?? 3,
      baseMs: o.retry?.baseMs ?? 100,
      maxMs: o.retry?.maxMs ?? 5000,
    };
    this.flushAt = Math.max(1, o.flushAt ?? 20);
    this.validate =
      o.validate !== undefined ? o.validate : env("NODE_ENV") === "production" ? false : "warn";
    this.flags = new FlagStore({
      load: () => this.send("GET", "/v1/flags"),
      ...(o.flags?.stream
        ? { stream: (signal: AbortSignal) => this.raw("GET", "/v1/flags/stream", undefined, undefined, signal, true) }
        : {}),
      ...(o.flags?.pollMs !== undefined ? { pollMs: o.flags.pollMs } : {}),
      onError: (e) => this.report(e, { op: "flags" }),
    });
    if (o.flags?.bootstrap) this.flags.set(o.flags.bootstrap);
  }

  #exposed = new Set<string>();
  /** True the first time this subject sees this variant (bounded memory). */
  firstExposure(key: string, subject: string, variant: string): boolean {
    const k = `${key}\u0000${subject}\u0000${variant}`;
    if (this.#exposed.has(k)) return false;
    if (this.#exposed.size >= 10_000) this.#exposed.clear();
    this.#exposed.add(k);
    return true;
  }

  report(err: unknown, info: { op: string; events?: number }): void {
    if (this.o.onError) return this.o.onError(err, info);
    if (this.o.logger?.error) return this.o.logger.error(`bivrotha: ${info.op} failed`, { err, ...info });
    console.error(`bivrotha: ${info.op} failed`, err);
  }

  async token(): Promise<string> {
    const o = this.o;
    if (o.apiKey) return o.apiKey;
    const now = Date.now();
    if (this.#jwt && this.#jwt.exp - 30_000 > now) return this.#jwt.token;
    const res = await (o.fetch ?? fetch)(`${this.baseUrl}/v1/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: o.clientId ?? "",
        client_secret: o.clientSecret ?? "",
      }),
    });
    if (!res.ok) throw await BivrothaError.from(res);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.#jwt = { token: j.access_token, exp: now + j.expires_in * 1000 };
    return j.access_token;
  }

  /** One request with retries; resolves an ok Response or throws BivrothaError. */
  async raw(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string,
    signal?: AbortSignal,
    stream = false,
  ): Promise<Response> {
    const o = this.o;
    const f = o.fetch ?? fetch;
    const sleep = o.sleep ?? defaultSleep;
    for (let attempt = 0; ; attempt++) {
      let err: BivrothaError;
      try {
        const headers: Record<string, string> = o.propertyId
          ? { "x-bivrotha-property": o.propertyId, "x-bivrotha-secret": o.apiKey as string }
          : { authorization: `Bearer ${await this.token()}` };
        headers["user-agent"] = `bivrotha-node/${SDK_VERSION}`;
        if (body !== undefined) headers["content-type"] = "application/json";
        if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
        if (stream) headers.accept = "text/event-stream";
        const timeout = stream ? undefined : AbortSignal.timeout(o.timeoutMs ?? 10_000);
        const sig = signal && timeout ? AbortSignal.any([signal, timeout]) : (signal ?? timeout);
        const init: RequestInit & { dispatcher?: unknown } = {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          ...(sig ? { signal: sig } : {}),
          ...(o.dispatcher ? { dispatcher: o.dispatcher } : {}),
        };
        const res = await f(`${this.baseUrl}${path}`, init);
        if (res.ok) return res;
        err = await BivrothaError.from(res);
      } catch (e) {
        if (e instanceof BivrothaError) err = e;
        else if (signal?.aborted) throw e;
        else err = new BivrothaError(0, e instanceof Error ? e.message : String(e), "network_error");
      }
      if (!err.retryable || attempt >= this.retry.maxRetries) throw err;
      const backoff = Math.random() * Math.min(this.retry.maxMs, this.retry.baseMs * 2 ** attempt);
      await sleep(Math.max(backoff, (err.retryAfter ?? 0) * 1000));
    }
  }

  async send<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const res = await this.raw(method, path, body, idempotencyKey);
    const text = res.status === 204 ? "" : await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Remote config, refreshed in the background; a missing document means no rules. */
  config(): RemoteConfig | undefined {
    const rc = this.o.remoteConfig ?? true;
    if (!rc || this.o.disabled) return undefined;
    const every = (typeof rc === "object" ? rc.refreshMs : undefined) ?? 60_000;
    if (!this.#configLoading && Date.now() - this.#configAt > every) {
      this.#configAt = Date.now();
      this.#configLoading = this.raw("GET", "/v1/config")
        .then((r) => r.json() as Promise<RemoteConfig>)
        .then((c) => {
          this.#config = c;
        })
        .catch((e: unknown) => {
          // 404: the property has no remote config; anything else is worth knowing.
          if (!(e instanceof BivrothaError && e.status === 404)) this.report(e, { op: "config" });
        })
        .finally(() => {
          this.#configLoading = undefined;
        });
    }
    return this.#config;
  }

  /** Wait for the first config load (used by flush so a kill switch applies to queued events). */
  async configReady(): Promise<void> {
    this.config();
    await this.#configLoading;
  }

  enqueue(e: Envelope): void {
    const max = this.o.maxQueueSize ?? 1000;
    if (this.#queue.length >= max) {
      this.report(new BivrothaError(0, `queue full (${max}); event dropped`, "queue_full"), {
        op: "track",
        events: 1,
      });
      return;
    }
    this.#queue.push(e);
    if (this.#queue.length >= this.flushAt || this.#closed) void this.flush();
    else if (!this.#timer) {
      this.#timer = setInterval(() => void this.flush(), this.o.flushIntervalMs ?? 5000);
      unref(this.#timer);
    }
  }

  get pending(): number {
    return this.#queue.length;
  }

  /** Sends everything queued; resolves when every in-flight batch settled. Never rejects. */
  async flush(): Promise<void> {
    while (this.#queue.length) {
      const chunk = this.#queue.splice(0, this.flushAt);
      const p = this.#sendChunk(chunk).finally(() => this.#inflight.delete(p));
      this.#inflight.add(p);
    }
    if (this.#timer && !this.#queue.length) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    await Promise.all([...this.#inflight]);
  }

  async #sendChunk(chunk: Envelope[]): Promise<void> {
    try {
      await this.configReady();
      const cfg = this.#config;
      const items = chunk
        .filter((e) => admits(cfg, e.eventName))
        .map((e) => (cfg?.redact?.length ? { ...e, attributes: redact(cfg, e.attributes) } : e));
      if (!items.length) return;
      if (items.length === 1 && this.flushAt === 1) {
        await this.send("POST", "/v1/events", items[0], items[0]?.eventId);
      } else {
        await this.send("POST", "/v1/batch", { events: items }, uuid());
      }
    } catch (e) {
      this.report(e, { op: "flush", events: chunk.length });
    }
  }

  async shutdown(): Promise<void> {
    this.#closed = true;
    this.flags.close();
    await this.flush();
  }
}

// Hand-off from #child to the constructor, so children share one Core without a public constructor arg.
let nextChild: [Core, ChildState] | undefined;

type ChildState = { consent: readonly Purpose[] | undefined; subject: Subject; context: Context | undefined };

export interface Profile {
  known?: boolean;
  asOf?: string;
  traits?: Props;
  preferences?: Record<string, { value: unknown; source?: string; confidence?: number; updatedAt?: string }>;
  interests?: Record<string, number | { score: number; source?: string }>;
  segments?: { id: string; enteredAt?: string }[];
  predictions?: Record<string, number>;
  flags?: Record<string, string>;
  consent?: { purposes?: string[]; receipt?: string; jurisdiction?: string };
  [k: string]: unknown;
}

export interface ConsentState {
  subject: string;
  purposes: string[];
  source?: string;
  receipt?: string;
  updatedAt?: string;
}

/**
 * The server client. Fail-closed on consent: nothing leaves without a granted purpose.
 * `E` types track() from your tracking plan.
 */
export class Bivrotha<E extends EventMap = EventMap> {
  readonly #c: Core;
  readonly #s: ChildState;

  constructor(o: ClientOptions) {
    const child = nextChild;
    nextChild = undefined;
    const core = child?.[0];
    const state = child?.[1];
    if (!core) {
      if (!o.disabled && !o.apiKey && !(o.clientId && o.clientSecret)) {
        throw new Error("apiKey or clientId+clientSecret required");
      }
      // The edge only accepts a bvk_ secret with its property id (X-Bivrotha-* headers).
      if (o.apiKey?.startsWith("bvk_") && !o.propertyId) {
        throw new Error("propertyId is required with a bvk_ apiKey");
      }
      for (const p of o.consent ?? []) purposeWire(p);
    }
    this.#c = core ?? new Core(o);
    this.#s = state ?? { consent: o.consent, subject: {}, context: undefined };
  }

  /** A client for one visitor's choice. Shares the queue, token and caches with this one. */
  withConsent(purposes: readonly Purpose[]): Bivrotha<E> {
    for (const p of purposes) purposeWire(p);
    return this.#child({ ...this.#s, consent: purposes });
  }

  /** A client bound to one request: consent, default subject and end-user context (IP, UA, page). */
  forRequest(r: { consent?: readonly Purpose[]; subject?: Subject; context?: Context }): Bivrotha<E> {
    for (const p of r.consent ?? []) purposeWire(p);
    return this.#child({
      consent: r.consent ?? this.#s.consent,
      subject: { ...this.#s.subject, ...r.subject },
      context: r.context ?? this.#s.context,
    });
  }

  #child(state: ChildState): Bivrotha<E> {
    nextChild = [this.#c, state];
    return new Bivrotha<E>(this.#c.o);
  }

  /** The purposes this client may send for, short form. */
  get purposes(): readonly PurposeName[] {
    return (this.#s.consent ?? []).map((p) => purposeName(p)).filter((p): p is PurposeName => !!p);
  }

  allowed(p: Purpose = "analytics"): boolean {
    const want = purposeName(p);
    return !!want && !!this.#s.consent?.some((c) => purposeName(c) === want);
  }

  /** Short-lived JWT via OAuth2 client credentials, cached until 30s before expiry. */
  token(): Promise<string> {
    return this.#c.token();
  }

  #envelope(event: string, props: Props, who: Subject, o: SendOptions, ids: Identifier[] = []): Envelope {
    const id = o.eventId ?? uuid7();
    const s = { ...this.#s.subject, ...who };
    const identifiers = [...(s.identifiers ?? []), ...ids];
    const c = o.context ?? this.#s.context;
    const ctx = c && {
      ...(c.page?.url ? { pageUrl: c.page.url } : {}),
      ...(c.page?.referrer ? { referrer: c.page.referrer } : {}),
      ...(c.userAgent ? { userAgent: c.userAgent } : {}),
      ...(c.locale ? { locale: c.locale } : {}),
      ...(c.timezone ? { timezone: c.timezone } : {}),
      ...(c.ip ? { ip: c.ip } : {}),
    };
    const at = o.occurredAt ?? new Date();
    return {
      eventId: id,
      eventName: event,
      schemaVersion: 1,
      occurredAt: typeof at === "string" ? at : at.toISOString(),
      subject: {
        propertyIdScoped: s.anonymousId ?? s.accountId ?? id,
        ...(s.accountId ? { accountId: s.accountId } : {}),
        ...(identifiers.length ? { identifiers } : {}),
      },
      purposes: [purposeWire(o.purpose ?? "analytics")],
      ...(o.consentRef ? { consentRef: o.consentRef } : {}),
      ...(ctx && Object.keys(ctx).length ? { context: ctx } : {}),
      attributes: props,
      provenance: { sdk: "bivrotha-node", sdkVersion: SDK_VERSION },
    };
  }

  #prepare(e: Envelope): Envelope | undefined {
    const out = this.#c.o.beforeSend ? this.#c.o.beforeSend(e) : e;
    return out ?? undefined;
  }

  #check(event: string, props: Props): void {
    const plan = this.#c.o.trackingPlan;
    const mode = this.#c.validate;
    if (!plan || !mode) return;
    const problems = checkEvent(plan, event, props);
    if (!problems.length) return;
    const fields = problems.map((p) => ({ path: p.split(":")[0] ?? "", rule: p }));
    const err = new BivrothaError(0, `event "${event}" breaks the tracking plan: ${problems.join("; ")}`, "invalid_event", fields);
    if (mode === "throw") throw err;
    if (this.#c.o.logger?.warn) this.#c.o.logger.warn(err.message, problems);
    else console.warn(err.message);
  }

  #opts(o: Purpose | SendOptions | undefined): SendOptions {
    return typeof o === "string" ? { purpose: o } : (o ?? {});
  }

  /**
   * Queues an event; it is sent in the next batch. Resolves false (nothing queued) when the purpose
   * is not consented. Send failures go to onError; call flush() before a serverless function returns.
   */
  async track<K extends keyof E & string>(
    event: K,
    props: E[K],
    who: Subject = {},
    opts?: Purpose | SendOptions,
  ): Promise<boolean> {
    const o = this.#opts(opts);
    if (!this.allowed(o.purpose)) return false;
    this.#check(event, props);
    if (this.#c.o.disabled) return true;
    const e = this.#prepare(this.#envelope(event, props, who, o));
    if (e) this.#c.enqueue(e);
    return true;
  }

  /** Sends consented events now, in one request; returns how many were sent. */
  async batch(
    events: { event: string; props?: Props; subject?: Subject; purpose?: Purpose; options?: SendOptions }[],
  ): Promise<number> {
    const items = events
      .filter((e) => this.allowed(e.purpose ?? e.options?.purpose))
      .map((e) => {
        this.#check(e.event, e.props ?? {});
        return this.#envelope(e.event, e.props ?? {}, e.subject ?? {}, { ...e.options, ...(e.purpose ? { purpose: e.purpose } : {}) });
      })
      .map((e) => this.#prepare(e))
      .filter((e): e is Envelope => !!e);
    await this.#c.configReady();
    const cfg = this.#c.config();
    const send = items
      .filter((e) => admits(cfg, e.eventName))
      .map((e) => (cfg?.redact?.length ? { ...e, attributes: redact(cfg, e.attributes) } : e));
    if (this.#c.o.disabled) return send.length;
    if (send.length) await this.#c.send("POST", "/v1/batch", { events: send }, uuid());
    return send.length;
  }

  async #direct(path: string, event: string, props: Props, who: Subject, o: SendOptions, ids: Identifier[] = []) {
    if (!this.allowed(o.purpose)) return false;
    if (this.#c.o.disabled) return true;
    const e = this.#prepare(this.#envelope(event, props, who, o, ids));
    if (e) await this.#c.send("POST", path, e, e.eventId);
    return true;
  }

  /** Links identifiers to a subject. Server-only: sends the normalised raw contact; the edge tokenises. */
  identify(who: Subject & { contact?: Contact; traits?: Props }, opts?: Purpose | SendOptions): Promise<boolean> {
    const { contact, traits, ...subject } = who;
    const ids = Object.entries(normalizeContact(contact ?? {})).map(([kind, value]) => ({ kind, value }));
    return this.#direct("/v1/identify", "identify", traits ?? {}, subject, this.#opts(opts), ids);
  }

  /** Joins an anonymous id to an account at login (ID-2). */
  alias(anonymousId: string, accountId: string, opts?: Purpose | SendOptions): Promise<boolean> {
    return this.#direct("/v1/identify", "identify", {}, { anonymousId, accountId }, this.#opts(opts));
  }

  /** Sets traits on a subject's profile. */
  traits(who: Subject, traits: Props, opts?: Purpose | SendOptions): Promise<boolean> {
    return this.#direct("/v1/traits", "traits", traits, who, this.#opts(opts));
  }

  /** Associates a subject with a group (store, team) and sets the group's traits (EV-11). Queued. */
  async group(groupId: string, traits: Props = {}, who: Subject = {}, opts?: Purpose | SendOptions): Promise<boolean> {
    const o = this.#opts(opts);
    if (!this.allowed(o.purpose)) return false;
    if (this.#c.o.disabled) return true;
    const e = this.#prepare(this.#envelope("$group", { groupId, traits }, who, o));
    if (e) this.#c.enqueue(e);
    return true;
  }

  /** The profile document (PRO-1). An unknown subject is `{known:false}`, not an error. */
  async profile(
    subject: string,
    opts: { purpose: Purpose; include?: string[]; keys?: string[]; explain?: boolean },
  ): Promise<Profile> {
    if (this.#c.o.disabled) return { known: false };
    const q = new URLSearchParams({ purpose: purposeName(opts.purpose) ?? opts.purpose });
    if (opts.include?.length) q.set("include", opts.include.join(","));
    if (opts.keys?.length) q.set("keys", opts.keys.join(","));
    if (opts.explain) q.set("explain", "1");
    try {
      return await this.#c.send("GET", `/v1/profiles/${encodeURIComponent(subject)}?${q}`);
    } catch (e) {
      if (e instanceof BivrothaError && e.status === 404) return { known: false };
      throw e;
    }
  }

  features(subject: string, patterns: string[], opts: { purpose: Purpose }): Promise<Record<string, unknown>> {
    if (this.#c.o.disabled) return Promise.resolve({});
    const q = new URLSearchParams({ keys: patterns.join(","), purpose: purposeName(opts.purpose) ?? opts.purpose });
    return this.#c.send("GET", `/v1/profiles/${encodeURIComponent(subject)}/features?${q}`);
  }

  readonly preferences = {
    get: (subject: string): Promise<Record<string, unknown>> =>
      this.#c.o.disabled
        ? Promise.resolve({})
        : this.#c.send("GET", `/v1/profiles/${encodeURIComponent(subject)}/preferences`),
    /** Stated preferences; inference never overwrites them (PREF-1). Needs the personalization purpose. */
    set: async (subject: string, values: Record<string, unknown>): Promise<boolean> => {
      if (!this.allowed("personalization")) return false;
      if (this.#c.o.disabled) return true;
      await this.#c.send("PUT", `/v1/profiles/${encodeURIComponent(subject)}/preferences`, { preferences: values }, uuid());
      return true;
    },
  };

  /**
   * Ranks candidate items for a subject (REC-12). The body is the edge's RecommendRequest:
   * unknown fields are rejected, so slot/catalog are not sent.
   */
  async recommend(req: {
    subject?: string;
    purpose?: Purpose;
    candidateIds?: string[];
    seenIds?: string[];
    limit?: number;
    /** @deprecated not part of the edge request; ignored. */
    slot?: string;
    /** @deprecated not part of the edge request; ignored. */
    catalog?: string;
  }): Promise<{ items: { itemId: string; score: number }[] }> {
    if (this.#c.o.disabled) return { items: [] };
    const body = {
      ...(req.subject ? { subjectId: req.subject } : {}),
      purpose: purposeWire(req.purpose ?? "recommendations"),
      ...(req.candidateIds ? { candidateIds: req.candidateIds } : {}),
      ...(req.seenIds ? { seenIds: req.seenIds } : {}),
      ...(req.limit ? { limit: req.limit } : {}),
    };
    const r = await this.#c.send<{ items?: { itemId: string; score: number }[] }>("POST", "/v1/recommend", body);
    return { items: r?.items ?? [] };
  }

  readonly segments = {
    /** Whether a subject is in a segment, and since when. */
    isMember: async (segmentId: string, subject: string): Promise<{ member: boolean; since?: string }> => {
      if (this.#c.o.disabled) return { member: false };
      const r = await this.#c.send<{ member?: boolean; since?: string }>(
        "GET",
        `/v1/segments/${encodeURIComponent(segmentId)}/membership/${encodeURIComponent(subject)}`,
      );
      return { member: !!r?.member, ...(r?.since ? { since: r.since } : {}) };
    },
  };

  readonly consent = {
    /** Stored consent for a subject (CON-4). */
    get: (subject: string): Promise<ConsentState> =>
      this.#c.send("GET", `/v1/consent/${encodeURIComponent(subject)}`),
    /** Records the purposes a subject granted, with the receipt from your consent tool. */
    set: async (subject: string, purposes: readonly Purpose[], o: { source?: string; receipt?: string } = {}) => {
      if (this.#c.o.disabled) return;
      await this.#c.send(
        "PUT",
        `/v1/consent/${encodeURIComponent(subject)}`,
        { purposes: purposes.map(purposeWire), ...o },
        uuid(),
      );
    },
    /** Withdraws purposes (all when omitted): collection stops and derived data is dropped (CON-6). */
    revoke: async (subject: string, purposes?: readonly Purpose[]) => {
      if (this.#c.o.disabled) return;
      await this.#c.send(
        "POST",
        "/v1/consent/revoke",
        { subject, ...(purposes ? { purposes: purposes.map(purposeWire) } : {}) },
        uuid(),
      );
    },
  };

  readonly events = {
    /** An event's fate: accepted, quarantined with a reason, or dropped for consent (EDGE-7). */
    get: (eventId: string): Promise<{ eventId: string; status: string; reason?: string; [k: string]: unknown }> =>
      this.#c.send("GET", `/v1/events/${encodeURIComponent(eventId)}`),
  };

  /**
   * A flag's variant for a subject, evaluated locally from the cached ruleset (no request per call).
   * Fails closed to `fallback` without the personalization purpose. Logs `$exposure` once per subject.
   */
  async flag(key: string, subject: string | undefined, opts: { segments?: string[]; fallback?: string } = {}): Promise<string> {
    return (await this.flagDecision(key, subject, opts)).variant;
  }

  async flagDecision(
    key: string,
    subject: string | undefined,
    opts: { segments?: string[]; fallback?: string } = {},
  ): Promise<Decision> {
    const fallback = opts.fallback ?? "control";
    const miss = (reason: Decision["reason"]): Decision => ({ key, variant: fallback, exposure: false, reason });
    if (this.#c.o.disabled) return miss("disabled");
    const granted = this.allowed("personalization");
    if (!granted) return miss("no_consent");
    let flags: Record<string, Flag>;
    try {
      flags = await this.#c.flags.get();
    } catch (e) {
      this.#c.report(e, { op: "flags" });
      return miss("unknown_flag");
    }
    const f = flags[key];
    if (!f) return miss("unknown_flag");
    const d = evaluate(f, subject, granted, opts.segments);
    if (d.exposure && subject && this.allowed("analytics") && this.#c.firstExposure(key, subject, d.variant)) {
      const e = this.#prepare(this.#envelope("$exposure", { flag: key, variant: d.variant }, { anonymousId: subject }, {}));
      if (e) this.#c.enqueue(e);
    }
    return d;
  }

  /** Every flag's variant for a subject. */
  async flags(subject: string | undefined, opts: { segments?: string[] } = {}): Promise<Record<string, string>> {
    if (this.#c.o.disabled || !this.allowed("personalization")) return {};
    const all = await this.#c.flags.get();
    const out: Record<string, string> = {};
    for (const k of Object.keys(all)) out[k] = (await this.flagDecision(k, subject, opts)).variant;
    return out;
  }

  /** Events waiting in the queue. */
  get pending(): number {
    return this.#c.pending;
  }

  /** Sends everything queued. Await it before a serverless handler returns. Never rejects. */
  flush(): Promise<void> {
    return this.#c.flush();
  }

  /** Flushes, stops timers and the flag stream. Call on SIGTERM. */
  shutdown(): Promise<void> {
    return this.#c.shutdown();
  }
}
