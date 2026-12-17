import { signWebhook, verifyWebhook } from "./webhook.js";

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
  clientId?: string;
  clientSecret?: string;
  maxRetries?: number;
  /** Granted purposes. Fail-closed: unset means nothing is sent. Per visitor, use withConsent. */
  consent?: Purpose[];
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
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
    const res = await (o.fetch ?? fetch)(`${o.baseUrl}/v1/oauth/token`, {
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
    method: "GET" | "POST" | "PUT",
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

  features(
    subject: string,
    patterns: string[],
    opts: { purpose: Purpose },
  ): Promise<Record<string, unknown>> {
    const q = new URLSearchParams({ keys: patterns.join(","), purpose: opts.purpose });
    return this.#send("GET", `/v1/profiles/${encodeURIComponent(subject)}/features?${q}`);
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

  recommend(req: {
    subject?: string;
    slot: string;
    catalog: string;
    limit?: number;
    purpose?: Purpose;
  }): Promise<{ items: unknown[] }> {
    return this.#send("POST", "/v1/recommend", req);
  }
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
