import { BivrothaError } from "./errors.js";
import { ROUTES } from "./routes.gen.js";

/** Channels a topic is switched per (MK-89). */
export type TopicChannel = "email" | "sms" | "push" | "in_app" | "chat" | "discord" | "post";

export interface PreferenceLinksOptions {
  /** Edge base URL, e.g. https://edge.bivrotha.com. */
  baseUrl: string;
  propertyId: string;
  /** The property's server secret. */
  apiKey: string;
  fetch?: typeof fetch;
}

export interface UnsubscribeLink {
  /** The link to put in a message or the List-Unsubscribe header. */
  url: string;
  token: string;
  expiresAt: string;
  topic: string | null;
  channel: string;
  linkId?: string;
  /** `List-Unsubscribe` and `List-Unsubscribe-Post` (RFC 8058), ready to set on the email. */
  headers?: Record<string, string>;
  /** For a Discord or in-app button. */
  button?: { url: string; label: string };
}

export interface ResolveCheck {
  subject: string;
  channel: TopicChannel;
  topic?: string;
  /** Answer for this time (RFC 3339); default now. */
  at?: string;
  scope?: { brand?: string; property?: string; group?: string };
}

export interface ResolveAnswer {
  subject: string;
  send: boolean;
  reason: string;
  rule: string;
  earliestSendAt: string | null;
  digest: string | null;
  language: string | null;
  format: string | null;
  transactional: boolean;
}

/** The record kept with a group opt-in (MK-12). */
export interface PreferenceConsent {
  source?: string;
  note?: string;
  noticeVersion?: string;
}

/**
 * Server-side group preferences (MK-12) and one-click unsubscribe links (MK-89). A standalone
 * client over the edge routes: server keys only. Subjects are encoded for you.
 */
export class PreferenceLinks {
  constructor(private readonly o: PreferenceLinksOptions) {}

  async #call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await (this.o.fetch ?? fetch)(`${this.o.baseUrl.replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        "x-bivrotha-property": this.o.propertyId,
        "x-bivrotha-secret": this.o.apiKey,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw await BivrothaError.from(res);
    return (await res.json()) as T;
  }

  #url(subject: string, group?: string) {
    const base = ROUTES.profilePreferences.replace("{subject}", encodeURIComponent(subject));
    return group ? `${base}?group=${encodeURIComponent(group)}` : base;
  }

  /**
   * Stores values for one group (a store, a brand) of the subject. A channel opt-in
   * (`channel_email: true`) under a group with `consent` writes a group-scoped receipt that is not
   * org consent. Returns the edge's answer (`changed`, `receiptId`).
   */
  setGroup(
    subject: string,
    group: string,
    values: Record<string, unknown>,
    consent?: PreferenceConsent,
  ): Promise<Record<string, unknown>> {
    return this.#call("PUT", this.#url(subject, group), {
      values,
      ...(consent ? { consent } : {}),
    });
  }

  /** One group's stored values; `*` lists every group the subject has answers for. */
  getGroup(subject: string, group: string): Promise<Record<string, unknown>> {
    return this.#call("GET", this.#url(subject, group));
  }

  /** The org's topics and the channels to ask about. */
  topics(): Promise<{ topics: unknown[]; channels: TopicChannel[] }> {
    return this.#call("GET", "/v1/preferences/topics");
  }

  /**
   * A one-click unsubscribe link for a topic on a channel (a channel alone when `topic` is
   * omitted). `ttlDays` is 1 to 730 (default 365). Put it in the message and, for email, in
   * `List-Unsubscribe` with `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058).
   */
  unsubscribeToken(
    subject: string,
    o: { channel: TopicChannel; topic?: string; ttlDays?: number },
  ): Promise<UnsubscribeLink> {
    return this.#call(
      "POST",
      `/v1/profiles/${encodeURIComponent(subject)}/preferences/unsubscribe-token`,
      o,
    );
  }

  /** May this message be sent (C3.2)? Ask right before sending. */
  resolve(check: ResolveCheck): Promise<ResolveAnswer> {
    return this.#call("POST", "/v1/preferences/resolve", check);
  }

  /** Up to 1,000 checks in one call; answers in the order asked. */
  resolveMany(checks: ResolveCheck[]): Promise<{ results: ResolveAnswer[] }> {
    return this.#call("POST", "/v1/preferences/resolve", { checks });
  }

  /** A link that opens the person's preference page; `topic` is preselected. */
  preferencesLink(
    subject: string,
    o: { topic?: string; channel?: TopicChannel; ttlSeconds?: number } = {},
  ): Promise<UnsubscribeLink> {
    return this.#call("POST", "/v1/preferences/links", { subject, purpose: "preferences", ...o });
  }

  /** Stops one link, or every link of a person. */
  revokeLinks(o: { linkId?: string; subject?: string }): Promise<{ revoked: number }> {
    return this.#call("POST", "/v1/preferences/links/revoke", o);
  }
}
