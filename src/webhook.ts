import { BivrothaError } from "./errors.js";
import { WEBHOOK_SUCCESSORS, WEBHOOK_TYPES, type WebhookEvent } from "./webhooks.gen.js";

/** The header Bivrotha deliveries carry the signature in. */
export const WEBHOOK_SIGNATURE_HEADER = "x-bivrotha-signature";

/** Webhook header format: `t=<unix seconds>,v1=<hex hmac-sha256 of "<t>.<body>">`. */
const enc = new TextEncoder();

const hex = (b: ArrayBuffer) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hmac(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function signWebhook(secret: string, body: string, t: number): Promise<string> {
  return `t=${t},v1=${await hmac(secret, `${t}.${body}`)}`;
}

/**
 * Verifies signature and rejects timestamps outside `toleranceSec` (replay guard). Any `v1` may
 * match: while a destination secret is being rotated the header carries one v1 per secret.
 */
export async function verifyWebhook(
  secret: string,
  body: string,
  header: string | null | undefined,
  opts: { toleranceSec?: number; now?: number } = {},
): Promise<boolean> {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.trim().split("=") as [string, string]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const v1s = parts.filter(([k, v]) => k === "v1" && v).map(([, v]) => v);
  if (!Number.isFinite(t) || v1s.length === 0) return false;
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (opts.toleranceSec ?? 300)) return false;
  const want = await hmac(secret, `${t}.${body}`);
  return v1s.some((v) => safeEqual(v, want));
}

/** The header that names the event type, and the one that carries the delivery id. */
export const WEBHOOK_EVENT_HEADER = "x-bivrotha-event";
export const WEBHOOK_DELIVERY_HEADER = "x-bivrotha-delivery";

/** A fetch `Headers`, or a plain header object such as Node's `req.headers`. */
export type WebhookHeaders =
  | { get(name: string): string | null }
  | Record<string, string | string[] | undefined>;

export interface ConstructEventOptions {
  /** Largest clock difference accepted, in seconds (default 300). */
  toleranceSec?: number;
  /** Current unix time in seconds (tests). */
  now?: number;
  /** The event type, when only the signature string is passed (else X-Bivrotha-Event is read). */
  event?: string;
  /** The delivery id, when only the signature string is passed. */
  deliveryId?: string;
  /** Throw `webhook_unknown_type` for a type this SDK version does not know (default false). */
  strict?: boolean;
}

function headerOf(h: WebhookHeaders, name: string): string | undefined {
  if (typeof (h as { get?: unknown }).get === "function") {
    return (h as { get(n: string): string | null }).get(name) ?? undefined;
  }
  for (const [k, v] of Object.entries(h as Record<string, string | string[] | undefined>)) {
    if (k.toLowerCase() === name) return (Array.isArray(v) ? v[0] : v) ?? undefined;
  }
  return undefined;
}

/** The type of a body that carries no X-Bivrotha-Event (journey sends, or a bare signature). */
function typeOfBody(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const b = data as Record<string, unknown>;
  if (typeof b.type === "string") return b.type; // management envelope, incident
  if (b.source === "bivrotha" && (b.status === "firing" || b.status === "resolved")) {
    return `alert.${b.status}`;
  }
  if (b.name === "journey.send") {
    const failed = (b.attributes as { reason?: unknown } | undefined)?.reason !== undefined;
    return failed ? "journey.message_failed" : "journey.message_sent";
  }
  if (typeof b.kind === "string" && "change_id" in b) return b.kind; // profile change
  return undefined;
}

/**
 * Verifies a webhook and returns it typed: `{ type, family, deliveryId, data }`. Pass the raw
 * body (before any JSON parsing) and the request headers, or just the signature string with
 * `opts.event`. Works for every Bivrotha webhook: data, management, alert, incident and journey.
 *
 * - The signature is the standard `t=<unix>,v1=<hmac>` (see verifyWebhook). The legacy
 *   `sha256=<hmac of body>` of status subscriptions made before 2026-12-19 is accepted too.
 * - Throws BivrothaError `webhook_signature_invalid` (bad or missing signature, or a timestamp
 *   outside the tolerance) and `webhook_payload_invalid` (the body is not JSON).
 * - The deprecated `segment_entered` / `segment_exited` arrive as `audience_entered` /
 *   `audience_exited`.
 * - A type this SDK version does not know is returned as it came (`family: null`, untyped
 *   `data`), so a type added later never breaks a receiver: handle it in the `default` branch.
 *   With `strict: true` it throws `webhook_unknown_type` instead.
 */
export async function constructEvent(
  secret: string,
  body: string | Uint8Array,
  headersOrSignature: WebhookHeaders | string | null | undefined,
  opts: ConstructEventOptions = {},
): Promise<WebhookEvent> {
  const raw = typeof body === "string" ? body : new TextDecoder().decode(body);
  const headers =
    typeof headersOrSignature === "object" && headersOrSignature ? headersOrSignature : undefined;
  const signature =
    (headers
      ? headerOf(headers, WEBHOOK_SIGNATURE_HEADER)
      : typeof headersOrSignature === "string"
        ? headersOrSignature
        : undefined) ?? "";
  const ok = signature.startsWith("sha256=")
    ? safeEqual(signature.slice(7), await hmac(secret, raw))
    : await verifyWebhook(secret, raw, signature, opts);
  if (!ok) {
    throw new BivrothaError(
      401,
      "webhook signature does not match the body, or its timestamp is outside the tolerance",
      "webhook_signature_invalid",
    );
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new BivrothaError(400, "webhook body is not JSON", "webhook_payload_invalid");
  }
  const named =
    (headers && headerOf(headers, WEBHOOK_EVENT_HEADER)) || opts.event || typeOfBody(data);
  const type = (named && WEBHOOK_SUCCESSORS[named]) || named;
  const family = type ? (WEBHOOK_TYPES as Record<string, string>)[type] : undefined;
  if (!type || (!family && opts.strict)) {
    throw new BivrothaError(
      400,
      type ? `unknown webhook event type ${type}` : "the webhook names no event type",
      "webhook_unknown_type",
    );
  }
  const deliveryId =
    (headers && headerOf(headers, WEBHOOK_DELIVERY_HEADER)) ||
    opts.deliveryId ||
    (family === "management" ? (data as { id?: unknown } | null)?.id : undefined);
  return {
    type,
    family: family ?? null,
    deliveryId: typeof deliveryId === "string" ? deliveryId : null,
    data,
  } as WebhookEvent;
}
