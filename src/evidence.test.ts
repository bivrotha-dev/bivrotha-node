import { expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { type EvidenceJwks, verifyDsrEvidence } from "./evidence.js";

interface EvidenceCase {
  name: string;
  /** Edits applied to a copy of the envelope: `signedChar` flips one character of `signed`. */
  change?: { signedChar?: number; body?: Record<string, unknown>; format?: string };
  keys?: "none";
  expect: { ok: boolean; reason?: string };
}
const { envelope, jwks, cases } = (
  whole as unknown as {
    evidence: { envelope: Record<string, unknown>; jwks: EvidenceJwks; cases: EvidenceCase[] };
  }
).evidence;

for (const c of cases) {
  it(c.name, () => {
    const e: Record<string, unknown> = { ...envelope };
    if (c.change?.body) e.body = { ...(envelope.body as object), ...c.change.body };
    if (c.change?.format) e.format = c.change.format;
    const at = c.change?.signedChar;
    if (at !== undefined) {
      const s = envelope.signed as string;
      e.signed = `${s.slice(0, at)}${s[at] === "A" ? "B" : "A"}${s.slice(at + 1)}`;
    }
    const out = verifyDsrEvidence(e, c.keys === "none" ? { keys: [] } : jwks);
    expect(out.ok).toBe(c.expect.ok);
    if (!out.ok) expect(out.reason).toBe(c.expect.reason);
    else expect(out).toMatchObject({ kid: envelope.kid });
  });
}

it("a null or foreign value is refused, not thrown on", () => {
  expect(verifyDsrEvidence(null, jwks)).toMatchObject({ ok: false });
  expect(verifyDsrEvidence({ format: "x" }, jwks)).toMatchObject({ ok: false });
});

// CS-48: the recipients of an erasure's evidence, from the shared conformance fragment.
import recipients from "../testdata/conformance.d/cs-p20.json";
import type { DsrRecipient } from "./evidence.js";

for (const c of recipients["dsr-recipients"].cases) {
  it(c.name, () => {
    const r = c.recipient as DsrRecipient;
    const called = r.onErasure === "forward" && r.action !== "none" && r.status !== "skipped";
    expect(called).toBe(c.expect.called);
    if (r.onErasure === "none") expect(r.action).toBe("none");
  });
}
