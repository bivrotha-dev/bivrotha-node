import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import { DELETION_RECORD_FORMAT, verifyDeletionRecord } from "./evidence.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const x = String(publicKey.export({ format: "jwk" }).x);
const jwks = { keys: [{ kty: "OKP" as const, crv: "Ed25519" as const, kid: "k1", x }] };
const body = {
  record: { id: "r1", targetKind: "property", counts: { events: 12 } },
  audit_head: { seq: 7, hash: "ab" },
};
const signed = Buffer.from(JSON.stringify(body));
const envelope = {
  format: DELETION_RECORD_FORMAT,
  kid: "k1",
  alg: "ed25519",
  signed: signed.toString("base64url"),
  signature: sign(null, signed, privateKey).toString("base64url"),
  body,
};

it("accepts an envelope signed with a published key", () => {
  expect(verifyDeletionRecord(envelope, jwks)).toMatchObject({
    ok: true,
    kid: "k1",
    record: body.record,
  });
});

it("refuses a changed body, an unknown key, another format and a missing envelope", () => {
  const record = { ...body.record, counts: { events: 0 } };
  const edited = { ...envelope, body: { ...body, record } };
  expect(verifyDeletionRecord(edited, jwks)).toMatchObject({
    ok: false,
    reason: "body differs from the signed bytes",
  });
  expect(verifyDeletionRecord(envelope, { keys: [] })).toMatchObject({ reason: "unknown key" });
  expect(verifyDeletionRecord({ ...envelope, format: "x" }, jwks)).toMatchObject({
    reason: "unsupported format",
  });
  expect(verifyDeletionRecord(null, jwks)).toMatchObject({ ok: false, reason: "not signed yet" });
  // change the first character, whatever it is (changing the last ones can leave a valid signature)
  const first = envelope.signature.startsWith("A") ? "B" : "A";
  const flipped = { ...envelope, signature: `${first}${envelope.signature.slice(1)}` };
  expect(verifyDeletionRecord(flipped, jwks)).toMatchObject({ ok: false });
});
