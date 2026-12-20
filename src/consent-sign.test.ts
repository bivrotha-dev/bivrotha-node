import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import whole from "../../conformance.json";
import { consentReceiptMessage } from "./consent-sign.js";
import { Bivrotha, type ClientOptions } from "./index.js";

describe("shared conformance suite: consent message", () => {
  const cases = (
    whole as unknown as {
      consentMessage: {
        cases: {
          name: string;
          input: Parameters<typeof consentReceiptMessage>[0];
          message: string;
        }[];
      };
    }
  ).consentMessage.cases;
  for (const c of cases)
    it(c.name, () => expect(consentReceiptMessage(c.input).toString()).toBe(c.message));
});

describe("signed consent writes (CS-23)", () => {
  it("builds the message the edge verifies", () => {
    const m = consentReceiptMessage({
      receiptId: "r1",
      subject: "u1",
      noticeVersion: "api",
      grant: ["Analytics", "personalization"],
      deny: ["advertising"],
      issuedAtMs: 1700000000000,
    });
    expect(m.toString()).toBe(
      "r1\nu1\napi\nd:advertising\ng:analytics\ng:personalization\nt:1700000000000\n",
    );
  });

  it("consent.set with sign sends the four fields and a signature that verifies", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ status: "accepted", changeId: "c", verified: "pending" }), {
          status: 202,
        }),
      );
    const bv = new Bivrotha({
      baseUrl: "https://e/",
      apiKey: "k",
      fetch: f,
      remoteConfig: false,
      onError: () => {},
    } as ClientOptions);
    const out = await bv.consent.set("u1", ["analytics"], {
      deny: ["ads"],
      sign: { kid: "k1", privateKey },
    });
    expect(out?.verified).toBe("pending");
    const body = JSON.parse(String(f.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ grant: ["analytics"], deny: ["advertising"], kid: "k1" });
    const msg = consentReceiptMessage({
      receiptId: String(body.receiptId),
      subject: "u1",
      noticeVersion: "api",
      grant: ["analytics"],
      deny: ["advertising"],
      issuedAtMs: Number(body.issuedAtMs),
    });
    expect(verify(null, msg, publicKey, Buffer.from(String(body.signature), "hex"))).toBe(true);
  });

  it("an unsigned write sends none of the four", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ status: "accepted" }), { status: 202 }));
    const bv = new Bivrotha({
      baseUrl: "https://e/",
      apiKey: "k",
      fetch: f,
      remoteConfig: false,
      onError: () => {},
    } as ClientOptions);
    await bv.consent.set("u1", ["analytics"]);
    const body = JSON.parse(String(f.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(Object.keys(body)).not.toContain("signature");
    expect(Object.keys(body)).not.toContain("kid");
  });
});
