import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import cases from "../testdata/conformance.d/cs-p43.json";
import { Admin } from "./admin";
import { type SubjectTimeline, verifySubjectTimeline } from "./index";

const defined = <T>(v: T | null | undefined): T => v as T;

const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.entries(v as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`)
      .join(",")}}`;
  return JSON.stringify(v);
};

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const jwks = {
  keys: [{ kid: "k1", x: publicKey.export({ format: "jwk" }).x as string }],
} as Parameters<typeof verifySubjectTimeline>[1];

function page(prevDigest: string | null, ref: string): SubjectTimeline {
  const doc = {
    subject: "s43",
    from: null,
    to: null,
    entries: [
      { at: "2026-12-01T00:00:00.000Z", type: "receipt" as const, source: "cmp", ref, detail: {} },
    ],
    prevDigest,
  };
  const digest = createHash("sha256").update(canonical(doc)).digest("hex");
  const signed = Buffer.from(JSON.stringify({ document: { digest }, audit_head: null }));
  return {
    ...doc,
    subjectHash: "subj_x",
    nextCursor: null,
    digest,
    signature: {
      alg: "ed25519",
      kid: "k1",
      value: sign(null, signed, privateKey).toString("base64url"),
      signed: signed.toString("base64url"),
    },
    verify: "",
    disclosuresCompleteFrom: null,
  };
}

describe("verifySubjectTimeline (CS-90)", () => {
  for (const c of cases.subjectTimeline.cases)
    it(c.name, () => {
      const first = page(null, "r1");
      const second = page(first.digest, "r2");
      let target = second;
      let prev: SubjectTimeline | undefined = first;
      if (c.tamper === "entry")
        target = { ...second, entries: [{ ...defined(second.entries[0]), ref: "x" }] };
      if (c.tamper === "chain") prev = page(null, "other");
      expect(verifySubjectTimeline(target, jwks, prev)).toMatchObject(c.expect);
    });

  it("an unknown key or a non-page does not verify, and nothing throws", () => {
    expect(verifySubjectTimeline(page(null, "r"), { keys: [] })).toMatchObject({
      ok: false,
      reason: "unknown key",
    });
    expect(verifySubjectTimeline(null, jwks)).toMatchObject({ ok: false });
  });

  it("Admin.consentTimeline reads GET /consent/subject/timeline", async () => {
    let url = "";
    const admin = new Admin({
      token: "t",
      orgId: "o",
      fetch: (async (u: string) => {
        url = String(u);
        return new Response(JSON.stringify(page(null, "r")), { status: 200 });
      }) as never,
    });
    await admin.consentTimeline("s43", { limit: 50 });
    const u = new URL(url);
    expect(u.pathname).toMatch(/\/consent\/subject\/timeline$/);
    expect(u.searchParams.get("subject")).toBe("s43");
    expect(u.searchParams.get("limit")).toBe("50");
  });
});
