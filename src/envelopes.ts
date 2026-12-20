import { BivrothaError } from "./errors.js";
import { signWebhook, WEBHOOK_SIGNATURE_HEADER } from "./webhook.js";

/** At most this many envelopes in one request (the edge answers 400 too_many past it). */
export const MAX_ENVELOPE_BATCH = 100;

/** One signed envelope; `type` is `<product>.<object>.<verb>` or an unlisted type a source rule maps. */
export interface SignedEnvelope {
  id: string;
  type: string;
  occurred_at: string;
  /** Absent only for an envelope a catalog rule writes as a context fact (a campaign send or cost, IN-76). */
  person?: { id: string; anonymous_id?: string; email?: string; email_verified?: boolean };
  org?: { id: string; name?: string };
  consent_ref?: string;
  /** The link, referral or campaign tracking id behind the event (IN-Q11). Never an identity key, and not the handoff Network ID. */
  attribution_id?: string;
  /** The deprecated old name of `attribution_id`, still read (docs/deprecation-policy.md); send `attribution_id`. */
  network_id?: string;
  purposes?: string[];
  context?: {
    page_url?: string;
    referrer?: string;
    user_agent?: string;
    locale?: string;
    timezone?: string;
    ip?: string;
    groups?: { kind: string; id: string; name?: string }[];
  };
  data?: Record<string, unknown>;
}

/** What became of one envelope of a batch. */
export interface EnvelopeResult {
  id: string;
  status: "accepted" | "ignored" | "invalid";
  events: number;
  error?: string;
  /** `anonymous`: the consent lane counted the event and did not profile it. */
  lane?: "anonymous";
  reason?: string;
}

/**
 * Sends signed envelopes to a connector source (`ingestUrl` from `POST /integrations`), signed with the
 * source's secret. A batch is 1 to MAX_ENVELOPE_BATCH envelopes in one request and is not atomic: read the
 * per-item results. Resolves one result per envelope, in order; a single envelope that the consent lane did
 * not keep resolves with `lane: "anonymous"`. Throws BivrothaError for a refused request (401, 400 too_many).
 */
export async function sendEnvelopes(
  ingestUrl: string,
  secret: string,
  envelopes: SignedEnvelope[],
  opts: { fetch?: typeof fetch; now?: () => number } = {},
): Promise<EnvelopeResult[]> {
  if (envelopes.length === 0 || envelopes.length > MAX_ENVELOPE_BATCH)
    throw new BivrothaError(
      400,
      `a batch holds 1 to ${MAX_ENVELOPE_BATCH} envelopes, got ${envelopes.length}`,
      "too_many",
    );
  const body = JSON.stringify(envelopes.length === 1 ? envelopes[0] : envelopes);
  const t = Math.floor((opts.now?.() ?? Date.now()) / 1000);
  const res = await (opts.fetch ?? fetch)(ingestUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [WEBHOOK_SIGNATURE_HEADER]: await signWebhook(secret, body, t),
    },
    body,
  });
  const json = (await res.json().catch(() => ({}))) as {
    results?: EnvelopeResult[];
    warnings?: { code: string }[];
    code?: string;
    message?: string;
  };
  if (!res.ok) throw new BivrothaError(res.status, json.message ?? `HTTP ${res.status}`, json.code);
  if (json.results) return json.results;
  const w = json.warnings?.[0];
  const e = envelopes[0] as SignedEnvelope;
  return [
    {
      id: e.id,
      status: "accepted",
      events: Number((json as { accepted?: number }).accepted ?? 0),
      ...(w ? { lane: "anonymous" as const, reason: w.code } : {}),
    },
  ];
}
