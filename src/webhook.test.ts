// Webhook verification and typed events (DX-41): the `webhooks` section of the one conformance
// file (sdk/conformance.json upstream, testdata/conformance.json in the public mirror).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import {
  BivrothaError,
  constructEvent,
  SAMPLE_WEBHOOKS,
  signWebhook,
  verifyWebhook,
  WEBHOOK_SUCCESSORS,
  WEBHOOK_TYPES,
  type WebhookEvent,
} from "./index.js";

interface Case {
  name: string;
  secret: string;
  now: number;
  signature: "v1" | "v1_overlap" | "sha256" | "none" | "bad";
  skew?: number;
  tamper?: boolean;
  bare?: boolean;
  strict?: boolean;
  event?: string;
  headers: Record<string, string>;
  body: string;
  expect: { type?: string; family?: string | null; deliveryId?: string | null; error?: string };
}

const cases = (whole as unknown as { webhooks: { cases: Case[] } }).webhooks.cases;

/** The legacy `sha256=<hex hmac(secret, body)>` form, signed with WebCrypto (no node: imports). */
async function legacySignature(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  return `sha256=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function signatureOf(c: Case): Promise<string | undefined> {
  if (c.signature === "none") return undefined;
  if (c.signature === "sha256") return legacySignature(c.secret, c.body);
  if (c.signature === "v1_overlap") {
    // a rotation overlap (IN-46): one v1 for the secret the receiver no longer holds, one for its own
    const t = c.now + (c.skew ?? 0);
    const other = await signWebhook("the old secret", c.body, t);
    const own = await signWebhook(c.secret, c.body, t);
    return `${other},v1=${own.split(",v1=")[1]}`;
  }
  const secret = c.signature === "bad" ? "another secret" : c.secret;
  return signWebhook(secret, c.body, c.now + (c.skew ?? 0));
}

describe("shared conformance suite: webhooks", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const sig = await signatureOf(c);
      const body = c.tamper ? `${c.body.slice(0, -2)}~${c.body.slice(-1)}` : c.body;
      const opts = {
        now: c.now,
        ...(c.strict && { strict: true }),
        ...(c.bare && c.event && { event: c.event }),
      };
      const arg = c.bare ? sig : { ...c.headers, ...(sig && { "x-bivrotha-signature": sig }) };
      const run = constructEvent(c.secret, body, arg, opts);
      if (c.expect.error) {
        const err = await run.then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(BivrothaError);
        expect((err as BivrothaError).code).toBe(c.expect.error);
        expect((err as BivrothaError).retryable).toBe(false);
        return;
      }
      const ev = (await run) as { type: string; family: string | null; deliveryId: string | null };
      expect({ type: ev.type, family: ev.family, deliveryId: ev.deliveryId }).toEqual(c.expect);
      expect((ev as unknown as { data: unknown }).data).toEqual(JSON.parse(c.body));
    });
  }
});

describe("constructEvent", () => {
  const now = 1797681600;
  it("accepts a fetch Headers, a header object and raw bytes", async () => {
    const body = JSON.stringify(SAMPLE_WEBHOOKS["key.rotate"]);
    const sig = await signWebhook("s", body, now);
    const h = new Headers({ "X-Bivrotha-Signature": sig, "X-Bivrotha-Event": "key.rotate" });
    const a = await constructEvent("s", body, h, { now });
    const bytes = new TextEncoder().encode(body);
    const b = await constructEvent("s", bytes, { "X-BIVROTHA-SIGNATURE": [sig] }, { now });
    expect(a.type).toBe("key.rotate");
    expect(b.type).toBe("key.rotate");
    // the management envelope's id is the delivery id when no header names one
    expect(a.deliveryId).toBe(SAMPLE_WEBHOOKS["key.rotate"].id);
  });

  it("narrows data on type", async () => {
    const body = JSON.stringify(SAMPLE_WEBHOOKS["key.rotate_overlap"]);
    const ev: WebhookEvent = await constructEvent("s", body, await signWebhook("s", body, now), {
      now,
    });
    let seconds = -1;
    switch (ev.type) {
      case "key.rotate_overlap":
        seconds = ev.data.detail.overlapSeconds;
        break;
      case "audience_entered":
        seconds = Object.keys(ev.data.profile.features).length;
        break;
      default:
        break;
    }
    expect(seconds).toBe(86400);
  });

  it("generated catalog: every type has a family and a sample", () => {
    const types = Object.keys(WEBHOOK_TYPES);
    expect(types.length).toBeGreaterThanOrEqual(17);
    expect(Object.keys(SAMPLE_WEBHOOKS).sort()).toEqual([...types].sort());
    expect(WEBHOOK_TYPES["key.rotate"]).toBe("management");
    expect(WEBHOOK_TYPES.audience_entered).toBe("data");
    expect(WEBHOOK_SUCCESSORS.segment_entered).toBe("audience_entered");
    expect(SAMPLE_WEBHOOKS.audience_entered.profile_id).toBeTruthy();
  });

  it("verifyWebhook still returns a boolean and rejects the legacy sha256 form", async () => {
    const sig = await signWebhook("s", "{}", now);
    expect(await verifyWebhook("s", "{}", sig, { now })).toBe(true);
    const legacy = await legacySignature("s", "{}");
    expect(await verifyWebhook("s", "{}", legacy, { now })).toBe(false);
  });
});
