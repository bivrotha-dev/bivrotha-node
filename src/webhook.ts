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
