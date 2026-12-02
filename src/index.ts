import { signWebhook, verifyWebhook } from "./webhook.js";

export { signWebhook, verifyWebhook };

export type Props = Record<string, unknown>;
export type Purpose = string;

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
  clientId?: string;
  clientSecret?: string;
  maxRetries?: number;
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
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Bivrotha {
  readonly #o: Required<Pick<ClientOptions, "maxRetries">> & ClientOptions;
  #jwt: { token: string; exp: number } | undefined;

  constructor(o: ClientOptions) {
    if (!o.apiKey && !(o.clientId && o.clientSecret)) {
      throw new Error("apiKey or clientId+clientSecret required");
    }
    this.#o = { maxRetries: 3, ...o, baseUrl: o.baseUrl.replace(/\/+$/, "") };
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
    method: "GET" | "POST",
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
        const headers: Record<string, string> = {
          authorization: `Bearer ${await this.token()}`,
        };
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

  /** The key is generated once per call and reused across retries (at-least-once, idempotent). */
  track(event: string, props: Props, who: Subject = {}, purpose?: Purpose): Promise<void> {
    const id = uuid();
    return this.#send("POST", "/v1/events", envelope(id, event, props, who, purpose), id);
  }

  batch(
    events: { event: string; props?: Props; subject?: Subject; purpose?: Purpose }[],
  ): Promise<void> {
    const items = events.map((e) =>
      envelope(uuid(), e.event, e.props ?? {}, e.subject ?? {}, e.purpose),
    );
    return this.#send("POST", "/v1/batch", { events: items }, uuid());
  }

  /** Server-only: sends the normalised raw contact over TLS; the edge tokenises it. */
  identify(who: Subject & { contact?: Contact; traits?: Props }): Promise<void> {
    const { contact, traits, ...subject } = who;
    return this.#send(
      "POST",
      "/v1/identify",
      {
        subject,
        ...(contact ? { contact: normalizeContact(contact) } : {}),
        ...(traits ? { traits } : {}),
      },
      uuid(),
    );
  }

  features(
    subject: string,
    patterns: string[],
    opts: { purpose: Purpose },
  ): Promise<Record<string, unknown>> {
    const q = new URLSearchParams({ names: patterns.join(","), purpose: opts.purpose });
    return this.#send("GET", `/v1/profiles/${encodeURIComponent(subject)}/features?${q}`);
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

function envelope(id: string, event: string, props: Props, who: Subject, purpose?: Purpose) {
  return {
    event_id: id,
    event,
    timestamp: new Date().toISOString(),
    subject: who,
    properties: props,
    ...(purpose ? { purpose } : {}),
  };
}
