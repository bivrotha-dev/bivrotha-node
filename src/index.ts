import { type FlagUser, LocalFlags, type LocalFlagsOptions } from "./flags.js";
import { signWebhook, verifyWebhook } from "./webhook.js";

export * from "./flags.js";
export { signWebhook, verifyWebhook };

export type Props = Record<string, unknown>;
/** The purpose vocabulary (short names are canonical; GET /api/v1/consent/purposes has the legal meanings). */
export const PURPOSES = [
  "personalization",
  "analytics",
  "advertising",
  "recommendations",
  "measurement",
  "research",
  "security",
  "clean_room",
] as const;
export type PurposeName = (typeof PURPOSES)[number];
/** A purpose in either form: `analytics` or `PURPOSE_ANALYTICS` (aliases like `personalisation` also work). */
export type Purpose = PurposeName | `PURPOSE_${Uppercase<PurposeName>}` | (string & {});

/** Stored consent of a subject (GET /v1/consent/{subject}). */
export interface ConsentState {
  subject: string;
  found: boolean;
  purposes: PurposeName[];
  receipts: {
    id: string;
    scopes: string[];
    purposes: PurposeName[];
    verified: boolean;
    revokedAt?: string;
    createdAt: string;
  }[];
}

/** What a revoke did, as machine-readable effects (collection_stopped, audiences_exited, ...). */
export interface RevokeResult {
  status: "accepted";
  subject: string;
  revoked: string[];
  erase: boolean;
  effects: string[];
  changeId: string;
}

export interface Subject {
  accountId?: string;
  anonymousId?: string;
}

export interface Contact {
  email?: string;
  phone?: string;
}

export interface ClientOptions {
  baseUrl: string;
  /** Static server key. Mutually exclusive with clientId/clientSecret. */
  apiKey?: string;
  /** Set with apiKey to send it as a property secret (X-Bivrotha-* headers) instead of a bearer token. */
  propertyId?: string;
  /** OAuth2 client credentials: client id = your org id, client secret = a bvk_ server key. */
  clientId?: string;
  clientSecret?: string;
  /**
   * Token endpoint for clientId/clientSecret. The management app serves it at
   * https://app.bivrotha.com/api/oauth/token; defaults to `${baseUrl}/v1/oauth/token` for compatibility.
   */
  tokenUrl?: string;
  maxRetries?: number;
  /** Granted purposes. Fail-closed: unset means nothing is sent. Per visitor, use withConsent. */
  consent?: Purpose[];
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** Result of importEvents; skipped = events whose purpose is not in this client's consent. */
export interface ImportResult {
  accepted: number;
  quarantined: number;
  skipped: number;
}

export class BivrothaError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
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
function uuid7(): string {
  const r = [...crypto.getRandomValues(new Uint8Array(10))].map((x) =>
    x.toString(16).padStart(2, "0"),
  );
  const ts = Date.now().toString(16).padStart(12, "0");
  const variant = (Number.parseInt(r[2] ?? "0", 16) & 0x3f) | 0x80;
  const h = `${ts}7${r[0]?.slice(1)}${r[1]}${variant.toString(16)}${r.slice(3).join("")}`;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const ALIASES: Record<string, string> = {
  personalisation: "personalization",
  functional: "security",
  ads: "advertising",
};
const purposeKey = (p: Purpose) => {
  const k = p.replace(/^PURPOSE_/i, "").toLowerCase().replace(/-/g, "_");
  return ALIASES[k] ?? k;
};
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Bivrotha {
  readonly #o: Required<Pick<ClientOptions, "maxRetries">> & ClientOptions;
  #jwt: { token: string; exp: number } | undefined;

  constructor(o: ClientOptions) {
    if (!o.apiKey && !(o.clientId && o.clientSecret)) {
      throw new Error("apiKey or clientId+clientSecret required");
    }
    // The edge only accepts a bvk_ secret with its property id (X-Bivrotha-* headers).
    if (o.apiKey?.startsWith("bvk_") && !o.propertyId) {
      throw new Error("propertyId is required with a bvk_ apiKey");
    }
    this.#o = { maxRetries: 3, ...o, baseUrl: o.baseUrl.replace(/\/+$/, "") };
  }

  /** A client for one visitor's choice; shares nothing mutable with this one. */
  withConsent(purposes: Purpose[]): Bivrotha {
    return new Bivrotha({ ...this.#o, consent: purposes });
  }

  #allowed(p: Purpose = "analytics"): boolean {
    return !!this.#o.consent?.some((c) => purposeKey(c) === purposeKey(p));
  }

  /** Short-lived JWT via OAuth2 client credentials, cached until 30s before expiry. */
  async token(): Promise<string> {
    const o = this.#o;
    if (o.apiKey) return o.apiKey;
    const now = Date.now();
    if (this.#jwt && this.#jwt.exp - 30_000 > now) return this.#jwt.token;
    const res = await (o.fetch ?? fetch)(o.tokenUrl ?? `${o.baseUrl}/v1/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: o.clientId ?? "",
        client_secret: o.clientSecret ?? "",
      }),
    });
    if (!res.ok) throw new BivrothaError(res.status, `token request failed: ${res.status}`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.#jwt = { token: j.access_token, exp: now + j.expires_in * 1000 };
    return j.access_token;
  }

  async #send<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    const o = this.#o;
    const f = o.fetch ?? fetch;
    const sleep = o.sleep ?? defaultSleep;
    for (let attempt = 0; ; attempt++) {
      let retryable = true;
      try {
        const headers: Record<string, string> = o.propertyId
          ? { "x-bivrotha-property": o.propertyId, "x-bivrotha-secret": o.apiKey as string }
          : { authorization: `Bearer ${await this.token()}` };
        if (body !== undefined) headers["content-type"] = "application/json";
        if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
        const res = await f(`${o.baseUrl}${path}`, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
        retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempt >= o.maxRetries) {
          throw new BivrothaError(res.status, await res.text());
        }
      } catch (e) {
        if (e instanceof BivrothaError || attempt >= o.maxRetries) throw e;
      }
      if (!retryable) throw new Error("unreachable");
      await sleep(Math.random() * Math.min(5000, 100 * 2 ** attempt));
    }
  }

  /** False (nothing sent) when the purpose is not consented. The key is reused across retries. */
  async track(event: string, props: Props, who: Subject = {}, purpose?: Purpose): Promise<boolean> {
    if (!this.#allowed(purpose)) return false;
    const id = uuid7();
    await this.#send("POST", "/v1/events", envelope(id, event, props, who, purpose), id);
    return true;
  }

  /** Sends only consented events; returns how many. */
  async batch(
    events: { event: string; props?: Props; subject?: Subject; purpose?: Purpose }[],
  ): Promise<number> {
    const items = events
      .filter((e) => this.#allowed(e.purpose))
      .map((e) => envelope(uuid7(), e.event, e.props ?? {}, e.subject ?? {}, e.purpose));
    if (items.length) await this.#send("POST", "/v1/batch", { events: items }, uuid());
    return items.length;
  }

  /** Server-only: sends the normalised raw contact over TLS; the edge tokenises it. */
  async identify(
    who: Subject & { contact?: Contact; traits?: Props },
    purpose?: Purpose,
  ): Promise<boolean> {
    if (!this.#allowed(purpose)) return false;
    const { contact, traits, ...subject } = who;
    const id = uuid7();
    const ids = Object.entries(normalizeContact(contact ?? {})).map(([kind, value]) => ({
      kind,
      value,
    }));
    await this.#send(
      "POST",
      "/v1/identify",
      envelope(id, "identify", traits ?? {}, subject, purpose, ids),
      id,
    );
    return true;
  }

  /**
   * Associates the subject's account with a group (store, team, company) and sets the group's
   * traits (POST /v1/group). Traits use the vocabulary's group fields (name, plan, industry, ...).
   */
  async group(
    groupId: string,
    traits: Props = {},
    who: Subject = {},
    purpose?: Purpose,
  ): Promise<boolean> {
    if (!this.#allowed(purpose)) return false;
    const id = uuid7();
    await this.#send(
      "POST",
      "/v1/group",
      envelope(id, "group", { ...traits, group_id: groupId }, who, purpose),
      id,
    );
    return true;
  }

  /**
   * Imports historical events with their real timestamps (POST /v1/import; property secret or
   * bearer only). Up to 395 days back, 1000 events per request, own rate limit, not billed as live,
   * no sampling or budgets. Event ids are kept when given, so re-running an import does not duplicate.
   */
  async importEvents(
    events: {
      event: string;
      occurredAt: string | Date;
      props?: Props;
      subject?: Subject;
      purpose?: Purpose;
      eventId?: string;
    }[],
  ): Promise<ImportResult> {
    const total: ImportResult = { accepted: 0, quarantined: 0, skipped: 0 };
    const items = events.filter((e) => this.#allowed(e.purpose));
    total.skipped = events.length - items.length;
    for (let i = 0; i < items.length; i += 1000) {
      const chunk = items.slice(i, i + 1000).map((e) => ({
        ...envelope(e.eventId ?? uuid7(), e.event, e.props ?? {}, e.subject ?? {}, e.purpose),
        occurredAt: new Date(e.occurredAt).toISOString(),
      }));
      const r = await this.#send<{ accepted: number; quarantined: number }>(
        "POST",
        "/v1/import",
        { events: chunk },
        uuid(),
      );
      total.accepted += r.accepted;
      total.quarantined += r.quarantined;
    }
    return total;
  }

  features(
    subject: string,
    patterns: string[],
    opts: { purpose: Purpose },
  ): Promise<Record<string, unknown>> {
    const q = new URLSearchParams({ keys: patterns.join(","), purpose: opts.purpose });
    return this.#send("GET", `/v1/profiles/${encodeURIComponent(subject)}/features?${q}`);
  }

  /**
   * Local flag evaluation (FLG-6): one ruleset per process, kept current over SSE, evaluated
   * in-process. Needs the property secret (propertyId + apiKey). Create once and reuse; per-visitor
   * consent goes in each call's `user.consent` (default: this client's consent).
   */
  flags(opts: LocalFlagsOptions = {}): LocalFlags {
    const o = this.#o;
    if (!o.propertyId || !o.apiKey) throw new Error("flags need propertyId and apiKey");
    const granted = (list: Purpose[], p: Purpose) =>
      list.some((c) => purposeKey(c) === purposeKey(p));
    return new LocalFlags(
      {
        baseUrl: o.baseUrl,
        headers: { "x-bivrotha-property": o.propertyId, "x-bivrotha-secret": o.apiKey },
        fetch: o.fetch ?? fetch,
        sleep: o.sleep ?? defaultSleep,
        consented: (p, u: FlagUser) => (u.consent ? granted(u.consent, p) : this.#allowed(p)),
        exposure: (flag, variant, u: FlagUser) => {
          const who: Subject = {};
          if (u.accountId) who.accountId = u.accountId;
          if (u.anonymousId) who.anonymousId = u.anonymousId;
          const c = u.consent ? this.withConsent(u.consent) : this;
          return c.track("$exposure", { flag, variant }, who);
        },
      },
      opts,
    );
  }

  /**
   * The profile document (traits, preferences, interests, segments, predictions, flags, consent,
   * activity, identities). `subject` is any identifier: an anonymous id, `account:<id>`,
   * `email:<address>` (tokenised server-side, never stored raw), `contact:<token>`. An unknown
   * subject resolves to `known: false`, never an error.
   */
  profile(subject: string, opts: ProfileOptions = {}): Promise<ProfileDocument> {
    return this.#send("GET", `/v1/profiles/${encodeURIComponent(subject)}?${profileQuery(opts)}`);
  }

  /** Up to 100 subjects in one call; a failing subject carries its own `error`. */
  lookup(
    subjects: string[],
    opts: ProfileOptions = {},
  ): Promise<{ profiles: (ProfileDocument | { subject: string; error: string; message: string })[] }> {
    const { include, keys, ...rest } = opts;
    return this.#send("POST", "/v1/profiles/lookup", {
      subjects,
      ...rest,
      ...(include ? { include: include.join(",") } : {}),
      ...(keys ? { keys: keys.join(",") } : {}),
    });
  }

  /** Stated preferences: inference never overwrites them. `set` takes `null` to clear one key. */
  get preferences() {
    const path = (s: string) => `/v1/profiles/${encodeURIComponent(s)}/preferences`;
    return {
      get: (subject: string): Promise<{ subject: string; preferences: Record<string, Preference> }> =>
        this.#send("GET", path(subject)),
      set: (
        subject: string,
        values: Record<string, unknown>,
      ): Promise<{ subject: string; changed: number; preferences: Record<string, Preference> }> =>
        this.#send("PUT", path(subject), { values }),
      clear: (subject: string): Promise<{ subject: string; cleared: number }> =>
        this.#send("DELETE", path(subject)),
      history: (subject: string): Promise<{ subject: string; history: unknown[] }> =>
        this.#send("GET", `${path(subject)}/history`),
    };
  }

  /** Joins an anonymous id to an account at login; says whether two profiles merged. */
  alias(
    anonymousId: string,
    accountId: string,
  ): Promise<{ profileId: string; merged: boolean; accountWasKnown: boolean; eventsMoved: number }> {
    return this.#send("POST", "/v1/alias", { anonymousId, accountId });
  }

  /** Account or group profile (a store, team or company): traits merge, `members` replace. */
  setGroup(
    groupId: string,
    body: { kind?: string; traits?: Props; members?: { subject: string; role?: string }[] },
  ): Promise<{ groupId: string; ok: boolean }> {
    return this.#send("PUT", `/v1/groups/${encodeURIComponent(groupId)}`, body);
  }

  getGroup(groupId: string): Promise<Record<string, unknown>> {
    return this.#send("GET", `/v1/groups/${encodeURIComponent(groupId)}`);
  }

  /** Profile changes after `after` (segment entered, interest crossed, score moved, ...). */
  changes(
    opts: { after?: string; subject?: string; limit?: number } = {},
  ): Promise<{ changes: ProfileChange[]; next: string }> {
    const q = new URLSearchParams();
    if (opts.after) q.set("after", opts.after);
    if (opts.subject) q.set("subject", opts.subject);
    if (opts.limit) q.set("limit", String(opts.limit));
    return this.#send("GET", `/v1/profiles/changes?${q}`);
  }

  /** Stored consent of a subject: what events without `purposes` inherit. */
  getConsent(subject: string): Promise<ConsentState> {
    return this.#send("GET", `/v1/consent/${encodeURIComponent(subject)}`);
  }

  /** Record consent stated in your own UI. Denials withdraw the purpose and what was derived from it. */
  setConsent(
    subject: string,
    c: {
      grant?: Purpose[];
      deny?: Purpose[];
      noticeVersion?: string;
      region?: string;
      bannerVariant?: string;
    },
  ): Promise<{ status: "accepted"; changeId: string }> {
    return this.#send("PUT", `/v1/consent/${encodeURIComponent(subject)}`, c);
  }

  /**
   * Revoke consent (all purposes when none are given). `erase: true` also deletes the subject's
   * raw events and tombstones it, like a deletion request.
   */
  revokeConsent(
    subject: string,
    opts: { purposes?: Purpose[]; erase?: boolean } = {},
  ): Promise<RevokeResult> {
    return this.#send("POST", "/v1/consent/revoke", { subject, ...opts });
  }

  /**
   * Ranks catalog items for a subject (docs/recommendations.md). The body is the same on the edge,
   * the management API and every SDK. Never empty for a non-empty catalog: an unknown or
   * unconsented subject gets trending, then popular, then newest, and `fallback` says why.
   * Report `recommendation_shown` / `recommendation_clicked` / `recommendation_converted` with
   * the returned `recId` to get the per-strategy report.
   */
  recommend(req: RecommendRequest): Promise<RecommendResponse> {
    return this.#send("POST", "/v1/recommend", req);
  }
}

export interface ProfileOptions {
  /** `personalization` (default), `analytics`, ... or the `PURPOSE_*` form. */
  purpose?: Purpose;
  /** Sections to return, e.g. `["interests", "segments"]`. */
  include?: string[];
  /** Globs over `<section>.<key>`, e.g. `["interest.fashion/*", "trait.plan"]`. */
  keys?: string[];
  /** Attach the events behind each interest and the definition behind each segment. */
  explain?: boolean;
}

export interface Preference {
  value: unknown;
  source: "stated" | "inferred" | "network";
  confidence: number;
  updatedAt: string | null;
  setBy?: string;
}

export interface ProfileChange {
  id: number;
  subject: string;
  kind: "segment_entered" | "segment_exited" | "interest_crossed" | "score_moved" | "preference_changed";
  detail: Record<string, unknown>;
  at: string;
}

export interface ProfileDocument {
  subject: string;
  known: boolean;
  profileId?: string | null;
  purpose: string;
  access: { allowed: boolean; reason: string; network: boolean };
  asOf: string;
  traits?: Record<string, { value: unknown; observedAt: string | null }>;
  preferences?: Record<string, Preference>;
  interests?: { node: string; score: number; source: "first_party" | "network"; lastSignalAt: string | null }[];
  segments?: { id: string; name: string; enteredAt: string | null }[];
  predictions?: Record<string, { score: number; scoredAt: string | null }>;
  flags?: Record<string, { variant: string; exposure: boolean }>;
  consent?: { purposes: string[]; receiptRef?: string | null; jurisdiction: string | null; verified: boolean; gpc: boolean; withdrawn: boolean };
  activity?: Record<string, unknown>;
  identities?: { kind: string; id: string }[];
  computed?: Record<string, unknown>;
}

export function profileQuery(o: ProfileOptions): URLSearchParams {
  const q = new URLSearchParams({ purpose: o.purpose ?? "personalization" });
  if (o.include?.length) q.set("include", o.include.join(","));
  if (o.keys?.length) q.set("keys", o.keys.join(","));
  if (o.explain) q.set("explain", "1");
  return q;
}

/** Proto-JSON event.v1.Envelope; the scoped id falls back to anonymous/account id, then the event id. */
function envelope(
  id: string,
  event: string,
  props: Props,
  who: Subject,
  purpose: Purpose = "analytics",
  identifiers: { kind: string; value: string }[] = [],
) {
  return {
    eventId: id,
    eventName: event,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    subject: {
      propertyIdScoped: who.anonymousId ?? who.accountId ?? id,
      ...(who.accountId ? { accountId: who.accountId } : {}),
      ...(identifiers.length ? { identifiers } : {}),
    },
    purposes: [`PURPOSE_${purposeKey(purpose).toUpperCase()}`],
    attributes: props,
    provenance: { sdk: "bivrotha-node", sdkVersion: "0.1.0" },
  };
}

export type RecommendStrategy =
  | "for_you"
  | "similar"
  | "bought_together"
  | "viewed_together"
  | "trending"
  | "new_for_you"
  | "recently_viewed"
  | "popular_in_segment"
  | "back_in_stock"
  | "price_dropped"
  | "popular"
  | "newest";

export interface RecommendRule {
  /** id, brand, category, owner, locale, currency or attributes.<key> */
  field: string;
  value: string;
  weight?: number;
}

/** The one recommend body (REC-12). */
export interface RecommendRequest {
  /** The id you send as the event subject; omit for anonymous (non-personal) recommendations. */
  subject?: string;
  /** A slot defined in config: supplies catalog, strategy, filters, rules and an experiment. */
  slot?: string;
  catalog?: string;
  strategy?: RecommendStrategy;
  /** Anchor item for similar, viewed_together and bought_together. */
  itemId?: string;
  segmentId?: string;
  /** Re-rank mode: rank only these ids (search results, an email's candidates). */
  candidateIds?: string[];
  seenIds?: string[];
  filters?: {
    priceMin?: number;
    priceMax?: number;
    currency?: string;
    categories?: string[];
    brands?: string[];
    owners?: string[];
    locale?: string;
    attributes?: Record<string, string>;
    inStock?: boolean;
    excludeSeen?: boolean;
    excludePurchased?: boolean;
    excludeIds?: string[];
  };
  rules?: {
    pin?: string[];
    boost?: RecommendRule[];
    bury?: RecommendRule[];
    diversity?: { field: string; max: number };
  };
  limit?: number;
  purpose?: Purpose;
  fields?: string[];
}

export interface RecommendedItem {
  id: string;
  /** Same as id (for clients of the pre-1.0 response). */
  itemId: string;
  score: number;
  reason: { code: string; text: string; itemId?: string };
  title?: string;
  url?: string;
  image?: string;
  price?: number;
  previousPrice?: number;
  currency?: string;
  brand?: string;
  category?: string;
  attributes?: Record<string, unknown>;
  available: boolean;
  stock?: number;
  owner?: string;
  locale?: string;
  updatedAt?: string;
}

export interface RecommendResponse {
  recId: string;
  slot?: string;
  catalog: string;
  strategy: RecommendStrategy | "keep_order";
  requestedStrategy?: RecommendStrategy;
  fallback?:
    | "no_subject"
    | "no_consent"
    | "cold_start"
    | "unknown_item"
    | "engine_unavailable"
    | "empty_catalog";
  personalized: boolean;
  flagKey?: string;
  variant?: string;
  exposed?: boolean;
  items: RecommendedItem[];
}
