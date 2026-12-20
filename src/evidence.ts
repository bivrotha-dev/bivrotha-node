import type * as NodeCrypto from "node:crypto";

// node:crypto is taken when a signature is checked, never when the SDK is imported: runtimes without
// it (Workers, edge isolates) still load the SDK, as the runtime smoke checks.
// shortcut: process.getBuiltinModule is Node 20.16+/22.3+, Bun and Deno 2; an older Node cannot check a signature, upgrade when the Node floor moves.
const nodeCrypto = (): typeof NodeCrypto => {
  const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
    ?.getBuiltinModule;
  const c = get?.("node:crypto") as typeof NodeCrypto | undefined;
  if (!c) throw new Error("checking a signature needs node:crypto (Node 20.16+, Bun or Deno)");
  return c;
};
const createHash = (alg: string) => nodeCrypto().createHash(alg);
const createPublicKey = (key: Parameters<typeof NodeCrypto.createPublicKey>[0]) =>
  nodeCrypto().createPublicKey(key);
const verify = (alg: null, data: Uint8Array, key: NodeCrypto.KeyObject, sig: Uint8Array) =>
  nodeCrypto().verify(alg, data, key, sig);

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
    ka.length === kb.length && ka.every((k) => k in b && same((a as never)[k], (b as never)[k]))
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

/** The format string of a signed consent proof (CS-17). */
export const CONSENT_PROOF_FORMAT = "bivrotha.consent-proof.v1";

/**
 * `GET /consent/subject/proof`: the signed evidence of one person's consent history. `body.history`
 * holds every stored change, oldest first (the answer, when, where, how, the notice hash and
 * version, the credential, the device class and the previous receipt); `body.state` the answer that
 * wins for each scope when the proof was made. The person is named by `subjectHash`.
 */
export interface ConsentProof {
  format: typeof CONSENT_PROOF_FORMAT;
  kid: string;
  keyId: string;
  alg: "ed25519";
  /** base64 of the exact bytes that were signed (the JSON of `body`). */
  signed: string;
  /** base64 Ed25519 signature over `signed`. */
  signature: string;
  body: {
    kind: "consent_proof";
    version: 1;
    orgId: string;
    subjectHash: string;
    propertyId: string | null;
    generatedAt: string;
    state: Record<string, unknown>[];
    history: Record<string, unknown>[];
    auditHead: { seq: number; hash: string } | null;
    [k: string]: unknown;
  };
}

export type ConsentProofCheck =
  | {
      ok: true;
      kid: string;
      generatedAt: string;
      changes: number;
      subjectHash: string;
      auditHead: unknown;
    }
  | { ok: false; kid: string | null; reason: string };

/**
 * Checks a consent proof offline, like verifyDsrEvidence: the Ed25519 signature over the exact
 * `signed` bytes with the key `kid` of the published key set, and that `body` is the parsed copy of
 * those bytes (so a document edited after signing fails). Never throws for a bad envelope.
 */
export function verifyConsentProof(envelope: unknown, jwks: EvidenceJwks): ConsentProofCheck {
  const e = envelope as Partial<ConsentProof> | null;
  const kid = typeof e?.kid === "string" ? e.kid : null;
  const bad = (reason: string): ConsentProofCheck => ({ ok: false, kid, reason });
  if (!e || typeof e !== "object") return bad("not a consent proof");
  if (e.format !== CONSENT_PROOF_FORMAT) return bad("unsupported format");
  if (e.alg !== "ed25519") return bad("unsupported algorithm");
  if (typeof e.signed !== "string" || typeof e.signature !== "string" || !e.body)
    return bad("not a consent proof");
  const jwk = jwks.keys?.find((k) => k.kid === kid);
  if (!jwk) return bad("unknown key");
  const bytes = (v: string) => Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  let ok = false;
  try {
    ok = verify(
      null,
      bytes(e.signed),
      createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: jwk.x }, format: "jwk" }),
      bytes(e.signature),
    );
  } catch {
    return bad("signature mismatch");
  }
  if (!ok) return bad("signature mismatch");
  let signed: unknown;
  try {
    signed = JSON.parse(bytes(e.signed).toString("utf8"));
  } catch {
    return bad("signed bytes are not JSON");
  }
  if (!same(signed, e.body)) return bad("body differs from the signed bytes");
  const body = signed as ConsentProof["body"];
  return {
    ok: true,
    kid: kid as string,
    generatedAt: body.generatedAt,
    changes: Array.isArray(body.history) ? body.history.length : 0,
    subjectHash: body.subjectHash,
    auditHead: body.auditHead,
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

/** The format string of a signed subject timeline page (CS-90). */
export const SUBJECT_TIMELINE_FORMAT = "bivrotha.subject-timeline.v1";

/** One entry of `GET /consent/subject/timeline`. */
export interface TimelineEntry {
  at: string;
  type:
    | "receipt"
    | "revoke"
    | "consent_change"
    | "opt_out"
    | "opt_in"
    | "policy_change"
    | "dsr"
    | "export"
    | "disclosure";
  source: string;
  ref: string;
  purposes?: string[];
  detail: Record<string, unknown>;
  auditSeq?: number;
  auditHash?: string;
}

/** One signed page of a person's timeline. `prevDigest` chains it to the page before. */
export interface SubjectTimeline {
  subject: string;
  subjectHash: string;
  from: string | null;
  to: string | null;
  entries: TimelineEntry[];
  nextCursor: string | null;
  prevDigest: string | null;
  digest: string;
  signature: { alg: "ed25519"; kid: string; value: string; signed: string };
  verify: string;
  disclosuresCompleteFrom: string | null;
}

export type TimelineCheck =
  | { ok: true; kid: string; digest: string; entries: number }
  | { ok: false; kid: string | null; reason: string };

const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`)
      .join(",")}}`;
  return JSON.stringify(v) ?? "null";
};

/**
 * Checks one timeline page offline: the digest is the SHA-256 of the canonical JSON of
 * `{subject, from, to, entries, prevDigest}`, the signed bytes name that digest, and the Ed25519
 * signature verifies with key `kid` of the published key set. With `prev` (the page before) it also
 * checks the chain. Never throws for a bad page.
 */
export function verifySubjectTimeline(
  page: unknown,
  jwks: EvidenceJwks,
  prev?: Pick<SubjectTimeline, "digest">,
): TimelineCheck {
  const p = page as Partial<SubjectTimeline> | null;
  const kid = typeof p?.signature?.kid === "string" ? p.signature.kid : null;
  const bad = (reason: string): TimelineCheck => ({ ok: false, kid, reason });
  if (!p || typeof p !== "object" || !p.signature || !Array.isArray(p.entries))
    return bad("not a timeline page");
  if (p.signature.alg !== "ed25519") return bad("unsupported algorithm");
  const { subject, from, to, entries, prevDigest } = p;
  const digest = createHash("sha256")
    .update(canonical({ subject, from, to, entries, prevDigest }))
    .digest("hex");
  if (digest !== p.digest) return bad("digest differs from the entries");
  if (prev && prevDigest !== prev.digest) return bad("page does not follow the previous page");
  const jwk = jwks.keys?.find((k) => k.kid === kid);
  if (!jwk) return bad("unknown key");
  const signed = Buffer.from(p.signature.signed, "base64url");
  try {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: jwk.x }, format: "jwk" });
    if (!verify(null, signed, key, Buffer.from(p.signature.value, "base64url")))
      return bad("signature mismatch");
    const body = JSON.parse(signed.toString("utf8")) as { document?: { digest?: string } };
    if (body.document?.digest !== digest) return bad("signed bytes name another digest");
  } catch {
    return bad("signature mismatch");
  }
  return { ok: true, kid: kid as string, digest, entries: entries.length };
}
