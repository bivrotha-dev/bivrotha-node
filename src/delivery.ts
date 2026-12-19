import type { WebhookHeaders } from "./webhook.js";

/** What the four standard delivery headers of a Bivrotha webhook say (IN-2). */
export interface WebhookDelivery {
  /** X-Bivrotha-Delivery: the same on every retry of one delivery, so de-duplicate on it. */
  deliveryId: string | null;
  /** X-Bivrotha-Attempt: 1 for the first try, then 2, 3, ... */
  attempt: number | null;
  /** X-Bivrotha-Event: the event name; `batch` for a webhook.signed destination (several events in one body). */
  event: string | null;
  /** X-Bivrotha-Payload-Version: the version of the body shape; 1 today. */
  payloadVersion: number | null;
}

function read(h: WebhookHeaders, name: string): string | null {
  if (typeof (h as { get?: unknown }).get === "function") {
    return (h as { get(n: string): string | null }).get(name) ?? null;
  }
  for (const [k, v] of Object.entries(h as Record<string, string | string[] | undefined>)) {
    if (k.toLowerCase() === name) return (Array.isArray(v) ? v[0] : v) ?? null;
  }
  return null;
}

const int = (v: string | null): number | null => {
  const n = v === null || !/^\d+$/.test(v.trim()) ? Number.NaN : Number(v);
  return Number.isSafeInteger(n) ? n : null;
};

/**
 * Reads the standard delivery headers of a webhook request: a fetch `Headers` or a plain object such
 * as Node's `req.headers`. A header that is missing, or an attempt or version that is not a whole
 * number, comes back `null`. It does not check the signature: use `constructEvent` for that.
 */
export function parseDelivery(headers: WebhookHeaders): WebhookDelivery {
  return {
    deliveryId: read(headers, "x-bivrotha-delivery"),
    attempt: int(read(headers, "x-bivrotha-attempt")),
    event: read(headers, "x-bivrotha-event"),
    payloadVersion: int(read(headers, "x-bivrotha-payload-version")),
  };
}
