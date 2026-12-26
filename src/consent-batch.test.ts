import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import cases from "../testdata/conformance.d/cs-p7.json";
import { Admin } from "./admin";
import { Bivrotha, CONSENT_PROOF_FORMAT, verifyConsentProof } from "./index";

type Body = Record<string, unknown>;
const grown = (b: unknown, n: number) =>
  b && typeof b === "object" && "rows" in b && typeof (b as Body).rows === "string"
    ? {
        ...(b as Body),
        rows: Array.from({ length: n }, (_, index) => ({ index, status: "accepted" })),
      }
    : b;

function fakeEdge(responses: { status: number; body: unknown }[]) {
  const seen: { method: string; path: string; body: Body }[] = [];
  const queue = [...responses];
  const f: typeof fetch = async (u, init) => {
    seen.push({
      method: String(init?.method),
      path: new URL(String(u)).pathname,
      body: init?.body ? JSON.parse(String(init.body)) : {},
    });
    const r = queue.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  const waits: number[] = [];
  const bv = new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    fetch: f,
    sleep: async (ms: number) => void waits.push(ms),
    remoteConfig: false,
  } as never);
  return { bv, seen, waits };
}

for (const c of cases.consentBatch.cases) {
  describe("consent batch", () => {
    it(c.name, async () => {
      // a response that says "all-accepted:N" stands for N accepted rows
      const responses = c.responses.map((r) => {
        const rows = (r.body as { rows: unknown }).rows;
        const n = typeof rows === "string" ? Number(rows.split(":")[1]) : 0;
        return {
          ...r,
          body: n ? { ...(r.body as Body), rows: (grown({ rows }, n) as Body).rows } : r.body,
        };
      });
      const { bv, seen } = fakeEdge(responses);
      const rows = Array.from({ length: c.rows }, (_, i) => ({
        subject: `s${i}`,
        grant: ["analytics"],
      }));
      const out = await bv.consent.setConsentBatch(rows);
      expect(seen).toHaveLength(c.requests);
      expect(seen[0]).toMatchObject({ method: c.request.method, path: c.request.path });
      expect((seen[0]?.body.rows as unknown[])?.length).toBe(c.request.rows);
      expect(out.accepted).toBe(c.result.accepted);
      expect(out.rejected).toBe(c.result.rejected);
      if ("rejectedIndexes" in c.result)
        expect(out.rows.filter((r) => r.status === "rejected").map((r) => r.index)).toEqual(
          c.result.rejectedIndexes,
        );
    });
  });
}

describe("consent lookup", () => {
  for (const c of cases.consentLookup.cases)
    it(c.name, async () => {
      const found = (from: number, n: number) =>
        Array.from({ length: n }, (_, i) => ({
          subject: `s${from + i}`,
          found: true,
          purposes: [],
          denied: [],
          state: {},
        }));
      const { bv, seen } = fakeEdge([
        { status: 200, body: { results: found(0, 1000) } },
        { status: 200, body: { results: found(1000, 1) } },
      ]);
      const out = await bv.consent.lookupConsent(
        Array.from({ length: c.subjects }, (_, i) => `s${i}`),
      );
      expect(seen).toHaveLength(c.requests);
      expect(seen[0]).toMatchObject({ method: "POST", path: c.request.path });
      expect(out).toHaveLength(c.result.count);
      expect([out[0]?.subject, out.at(-1)?.subject]).toEqual([c.result.first, c.result.last]);
    });
});

describe("consent proof", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const x = String(publicKey.export({ format: "jwk" }).x);
  const jwks = { keys: [{ kty: "OKP" as const, crv: "Ed25519" as const, kid: "ev_1", x }] };
  const make = () => {
    const body = {
      kind: "consent_proof",
      version: 1,
      orgId: "o",
      subjectHash: "subj_1",
      propertyId: null,
      generatedAt: "2026-12-19T10:00:00Z",
      state: [],
      history: [{ id: "r1" }, { id: "r2", previousReceiptId: "r1" }],
      auditHead: null,
    };
    const signed = Buffer.from(JSON.stringify(body));
    return {
      format: CONSENT_PROOF_FORMAT,
      kid: "ev_1",
      keyId: "ev_1",
      alg: "ed25519",
      signed: signed.toString("base64"),
      signature: sign(null, signed, privateKey).toString("base64"),
      body,
    };
  };
  for (const c of cases.consentProof.cases)
    it(c.name, () => {
      const p = make();
      if (c.tamper) p.body.history = [];
      const r = verifyConsentProof(p, jwks);
      expect(r).toMatchObject(c.expect);
      if (r.ok) expect(r).toMatchObject({ changes: 2, subjectHash: "subj_1" });
    });
  it("an unknown key or format does not verify, and nothing throws", () => {
    expect(verifyConsentProof(make(), { keys: [] })).toMatchObject({
      ok: false,
      reason: "unknown key",
    });
    expect(verifyConsentProof({ ...make(), format: "x" }, jwks)).toMatchObject({ ok: false });
    expect(verifyConsentProof(null, jwks)).toMatchObject({ ok: false });
  });
  it("Admin.proofConsentSubject reads GET /consent/subject/proof", async () => {
    let url = "";
    const admin = new Admin({
      token: "t",
      orgId: "o",
      fetch: (async (u: string) => {
        url = String(u);
        return new Response(JSON.stringify(make()), { status: 200 });
      }) as never,
    });
    const p = await admin.proofConsentSubject("s17", { propertyId: "p1" });
    expect(new URL(url).pathname).toMatch(/\/consent\/subject\/proof$/);
    expect(new URL(url).searchParams.get("subject")).toBe("s17");
    expect(p.format).toBe(CONSENT_PROOF_FORMAT);
  });
});
