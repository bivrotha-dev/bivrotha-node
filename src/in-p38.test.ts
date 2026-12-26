import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { signWebhook, verifyWebhook } from "./webhook.js";

interface PanelCase {
  name: string;
  secret: string;
  t: number;
  signed: string;
  header: string;
}

describe("shared conformance suite: signedPanelRead (IN-77)", () => {
  const cases = (whole as unknown as { signedPanelRead: { cases: PanelCase[] } }).signedPanelRead
    .cases;
  for (const c of cases) {
    it(c.name, async () => {
      expect(await signWebhook(c.secret, c.signed, c.t)).toBe(c.header);
      expect(await verifyWebhook(c.secret, c.signed, c.header, { now: c.t })).toBe(true);
      expect(await verifyWebhook(c.secret, `${c.signed}&x=1`, c.header, { now: c.t })).toBe(false);
    });
  }
});
