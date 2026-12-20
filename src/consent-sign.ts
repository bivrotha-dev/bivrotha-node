import type { KeyObject } from "node:crypto";

/** What signs a consent write: your Ed25519 private key and the kid you registered its public key under. */
export interface ConsentSigner {
  /** The key id registered with PUT /api/v1/consent/cmp-keys (use `api` or `any`). */
  kid: string;
  /** Ed25519 private key: a KeyObject, or PEM (PKCS#8) text. Never leaves this process. */
  privateKey: KeyObject | string;
}

/**
 * The string a signed consent write signs (the same shape as a CMP receipt, CS-23): receiptId,
 * subject and noticeVersion lines, then `g:<purpose>` or `d:<purpose>` per purpose sorted by name,
 * then `t:<issuedAtMs>`. Purposes are the names as sent, lower-cased.
 */
export function consentReceiptMessage(r: {
  receiptId: string;
  subject: string;
  noticeVersion: string;
  grant: readonly string[];
  deny?: readonly string[];
  issuedAtMs: number;
}): Buffer {
  const want = new Map<string, boolean>();
  for (const p of r.grant) want.set(p.toLowerCase(), true);
  for (const p of r.deny ?? []) want.set(p.toLowerCase(), false);
  const lines = [...want.keys()].sort().map((p) => `${want.get(p) ? "g" : "d"}:${p}\n`);
  return Buffer.from(
    `${r.receiptId}\n${r.subject}\n${r.noticeVersion}\n${lines.join("")}t:${r.issuedAtMs}\n`,
  );
}

/** receiptId, issuedAtMs, kid and signature (hex) for a write; all four go in the request together. */
export async function signConsent(
  s: ConsentSigner,
  r: Omit<Parameters<typeof consentReceiptMessage>[0], "receiptId" | "issuedAtMs">,
): Promise<{ receiptId: string; issuedAtMs: number; kid: string; signature: string }> {
  // loaded here so importing the SDK never needs node:crypto (edge runtimes without it still work); the
  // specifier is not a literal so a bundler for those runtimes does not try to resolve it
  const crypto = "node:crypto";
  const { createPrivateKey, randomUUID, sign } = (await import(crypto)) as typeof import("node:crypto");
  const receiptId = randomUUID();
  const issuedAtMs = Date.now();
  const key = typeof s.privateKey === "string" ? createPrivateKey(s.privateKey) : s.privateKey;
  const signature = sign(null, consentReceiptMessage({ ...r, receiptId, issuedAtMs }), key);
  return { receiptId, issuedAtMs, kid: s.kid, signature: signature.toString("hex") };
}
