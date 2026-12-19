import { describe, expect, it } from "vitest";
import { signWebhook, verifyWebhook } from "./index.js";

const now = 1797681600;
const body = '{"type":"events","events":[{"name":"audience_entered"}]}';

describe("webhook rotation (F-P39)", () => {
  it("verifies a delivery signed with the new and the old secret", async () => {
    const header = `${await signWebhook("whsec_new", body, now)},v1=${(await signWebhook("whsec_old", body, now)).split("v1=")[1]}`;
    expect(header.match(/v1=/g)).toHaveLength(2);
    expect(await verifyWebhook("whsec_new", body, header, { now })).toBe(true);
    expect(await verifyWebhook("whsec_old", body, header, { now })).toBe(true);
    expect(await verifyWebhook("whsec_other", body, header, { now })).toBe(false);
  });
  it("after the rotation only the new secret verifies", async () => {
    const header = await signWebhook("whsec_new", body, now);
    expect(await verifyWebhook("whsec_old", body, header, { now })).toBe(false);
  });
});
