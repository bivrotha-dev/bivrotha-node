import { createPublicKey, verify } from "node:crypto";

/** The format string of a signed DSR evidence envelope. */
export const DSR_EVIDENCE_FORMAT = "bivrotha.dsr-evidence.v2";

/**
 * One recipient of the person's data in the evidence of an erasure or restriction (CS-48): who it
 * is, what was done for it and how it ended. `kind`: `destination`, `audience_destination`,
 * `warehouse_export`, `webhook`, `collaboration` or `licensed_output`. `action`: `vendor_delete_api`,
 * `subject_erased_event`, `tombstone_row`, `signed_tombstone` or `none` (listed, not called).
 */
export interface DsrRecipient {
  kind: string;
  id: string;
  name: string;
  /** `delivery_log` (it was sent something) or `configuration` (it is set up to receive data). */
  basis: "delivery_log" | "configuration";
  onErasure: "forward" | "none";
  action: string;
  status: "sent" | "failed" | "skipped";
  /** Why a recipient was skipped or failed (a short code); absent otherwise. */
  reason?: string;
  httpStatus?: number;
  /** When the recipient was settled (RFC 3339). */
  at: string;
}

/** What `GET /dsr/{id}` returns as `evidence` once the request is completed. */
export interface DsrEvidence {
  format: typeof DSR_EVIDENCE_FORMAT;
  kid: string;
  alg: "ed25519";
  /** base64url of the exact bytes that were signed (the JSON of `body`). */
  signed: string;
  /** base64url Ed25519 signature over `signed`. */
  signature: string;
  body: {
    evidence: {
      request_id: string;
      kind: string;
      completed_ms: number;
      subject_hash: string;
      /** Every recipient the person's data went to and what was done for it (CS-48). */
      recipients?: DsrRecipient[];
      [k: string]: unknown;
    };
    audit_head: { seq: number; hash: string } | null;
  };
}

/** `/.well-known/bivrotha-evidence-keys.json`. */
export interface EvidenceJwks {
  keys: { kty: "OKP"; crv: "Ed25519"; kid: string; x: string; [k: string]: unknown }[];
}

export type EvidenceCheck =
  | { ok: true; kid: string; requestId: string; completedMs: number; auditHead: unknown }
  | { ok: false; kid: string | null; reason: string };

const same = (a: unknown, b: unknown): boolean => {
  if (a === null || typeof a !== "object" || b === null || typeof b !== "object") return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every((k) => k in b && same((a as never)[k], (b as never)[k]))
  );
};

/**
 * Checks DSR evidence offline: the Ed25519 signature over the exact `signed` bytes with the key
 * `kid` of the published key set, and that `body` is the parsed copy of those bytes. Never
 * throws for a bad envelope; `reason` says what failed (`signature mismatch`, `unknown key`, ...).
 * Pass `jwks` fetched from https://bivrotha.com/.well-known/bivrotha-evidence-keys.json (keep a
 * copy: retired keys stay listed, so old evidence keeps verifying).
 */
export function verifyDsrEvidence(envelope: unknown, jwks: EvidenceJwks): EvidenceCheck {
  const e = envelope as Partial<DsrEvidence> | null;
  const kid = typeof e?.kid === "string" ? e.kid : null;
  const bad = (reason: string): EvidenceCheck => ({ ok: false, kid, reason });
  if (!e || typeof e !== "object") return bad("not an evidence envelope");
  if (e.format !== DSR_EVIDENCE_FORMAT) return bad("unsupported format");
  if (e.alg !== "ed25519") return bad("unsupported algorithm");
  if (typeof e.signed !== "string" || typeof e.signature !== "string" || !e.body)
    return bad("not an evidence envelope");
  const jwk = jwks.keys?.find((k) => k.kid === kid);
  if (!jwk) return bad("unknown key");
  let ok = false;
  try {
    ok = verify(
      null,
      Buffer.from(e.signed, "base64url"),
      createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: jwk.x }, format: "jwk" }),
      Buffer.from(e.signature, "base64url"),
    );
  } catch {
    return bad("signature mismatch");
  }
  if (!ok) return bad("signature mismatch");
  let signed: unknown;
  try {
    signed = JSON.parse(Buffer.from(e.signed, "base64url").toString("utf8"));
  } catch {
    return bad("signed bytes are not JSON");
  }
  if (!same(signed, e.body)) return bad("body differs from the signed bytes");
  const body = signed as DsrEvidence["body"];
  return {
    ok: true,
    kid: kid as string,
    requestId: body.evidence.request_id,
    completedMs: body.evidence.completed_ms,
    auditHead: body.audit_head,
  };
}

/** The format string of a signed deletion record (a purged property or org, OP-20). */
export const DELETION_RECORD_FORMAT = "bivrotha.deletion-record.v1";

/** `envelope` of `GET /properties/{id}/deletion-record`: the engine's signature over the record. */
export interface DeletionEnvelope {
  format: typeof DELETION_RECORD_FORMAT;
  kid: string;
  alg: "ed25519";
  /** base64url of the exact bytes that were signed (the JSON of `body`). */
  signed: string;
  /** base64url Ed25519 signature over `signed`. */
  signature: string;
  body: { record: Record<string, unknown>; audit_head: { seq: number; hash: string } | null };
}

export type DeletionRecordCheck =
  | { ok: true; kid: string; record: Record<string, unknown>; auditHead: unknown }
  | { ok: false; kid: string | null; reason: string };

/**
 * Checks a deletion record offline, like verifyDsrEvidence: the Ed25519 signature over the exact
 * `signed` bytes with the key `kid` of the published key set, and that `body` is the parsed copy.
 * Pass the record's `envelope`; a record the engine has not signed yet has `envelope: null` and is
 * answered `not signed yet`. Never throws.
 */
export function verifyDeletionRecord(envelope: unknown, jwks: EvidenceJwks): DeletionRecordCheck {
  if (envelope === null || envelope === undefined)
    return { ok: false, kid: null, reason: "not signed yet" };
  const e = envelope as Partial<DeletionEnvelope>;
  const kid = typeof e.kid === "string" ? e.kid : null;
  const bad = (reason: string): DeletionRecordCheck => ({ ok: false, kid, reason });
  if (typeof envelope !== "object") return bad("not a deletion envelope");
  if (e.format !== DELETION_RECORD_FORMAT) return bad("unsupported format");
  if (e.alg !== "ed25519") return bad("unsupported algorithm");
  if (typeof e.signed !== "string" || typeof e.signature !== "string" || !e.body)
    return bad("not a deletion envelope");
  const jwk = jwks.keys?.find((k) => k.kid === kid);
  if (!jwk) return bad("unknown key");
  try {
    const ok = verify(
      null,
      Buffer.from(e.signed, "base64url"),
      createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: jwk.x }, format: "jwk" }),
      Buffer.from(e.signature, "base64url"),
    );
    if (!ok) return bad("signature mismatch");
  } catch {
    return bad("signature mismatch");
  }
  let signed: unknown;
  try {
    signed = JSON.parse(Buffer.from(e.signed, "base64url").toString("utf8"));
  } catch {
    return bad("signed bytes are not JSON");
  }
  if (!same(signed, e.body)) return bad("body differs from the signed bytes");
  const body = signed as DeletionEnvelope["body"];
  return { ok: true, kid: kid as string, record: body.record, auditHead: body.audit_head };
}
