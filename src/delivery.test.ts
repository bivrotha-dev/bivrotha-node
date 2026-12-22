// The standard delivery headers (IN-2): the `webhookDelivery` section of the one conformance file
// (sdk/conformance.json upstream, testdata/conformance.json in the public mirror).
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { constructEvent, parseDelivery, signWebhook, verifyWebhook } from "./index.js";

interface Case {
  name: string;
  headers: Record<string, string>;
  expect: Record<string, string | number | null>;
}

const file = ["../testdata/conformance.json", "../testdata/conformance.json"]
  .map((p) => new URL(p, import.meta.url))
  .find((u) => existsSync(u));
if (!file) throw new Error("conformance.json not found");
const cases = (JSON.parse(readFileSync(file, "utf8")) as { webhookDelivery: { cases: Case[] } })
  .webhookDelivery.cases;

describe("shared conformance suite: webhook delivery headers", () => {
  for (const c of cases) it(c.name, () => expect(parseDelivery(c.headers)).toEqual(c.expect));

  it("reads a fetch Headers and a Node header object with array values", () => {
    const h = new Headers({ "X-Bivrotha-Delivery": "d", "X-Bivrotha-Attempt": "3" });
    expect(parseDelivery(h)).toEqual({
      deliveryId: "d",
      attempt: 3,
      event: null,
      payloadVersion: null,
    });
    expect(parseDelivery({ "x-bivrotha-event": ["a", "b"] }).event).toBe("a");
  });

  // Status subscriptions and the audit export sign `t=,v1=` plus the old `sha256=<hmac of body>`
  // part until 2027-03-19 (IN-3): a receiver reading t and v1 ignores the extra part.
  it("verifyWebhook and constructEvent ignore the extra sha256 part of the signature header", async () => {
    const body = JSON.stringify({ type: "incident.created", incident: { id: "i" } });
    const t = 1_797_681_600;
    const header = `${await signWebhook("s", body, t)},sha256=${"0".repeat(64)}`;
    expect(await verifyWebhook("s", body, header, { now: t })).toBe(true);
    expect(await verifyWebhook("other", body, header, { now: t })).toBe(false);
    expect((await constructEvent("s", body, header, { now: t })).type).toBe("incident.created");
  });
});
