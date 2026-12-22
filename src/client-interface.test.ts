// DX-44: bv.client({ subject, consent }) is a BivrothaClient bound to one visitor.
import { describe, expect, it } from "vitest";
import { exerciseClient, pinned, purposeListCases } from "../testdata/client-contract.test-d";
import type { BivrothaClient } from "./index.js";
import { createTestClient } from "./testing.js";

const hero = {
  key: "checkout_v2",
  enabled: true,
  default_variant: "control",
  variants: [{ key: "b", weight: 1 }],
};

describe("Bivrotha.client()", () => {
  it("is assignable to the contract and binds the subject", async () => {
    const t = createTestClient();
    const c: BivrothaClient = t.client.client({
      subject: { accountId: "acct_1" },
      consent: ["analytics", "personalization"],
    });
    await c.track("page_view", { path: "/" });
    const [hit] = await t.tracked("page_view");
    expect(hit?.subject.accountId).toBe("acct_1");
    await t.client.shutdown();
  });

  for (const k of purposeListCases) {
    it(`setConsent(list): ${k.name}`, async () => {
      const t = createTestClient();
      const c = t.client.client({ subject: { accountId: "acct_1" }, consent: [] });
      await c.setConsent(k.purposes as never);
      expect(pinned(c.consentState(), k)).toEqual(k.expect);
      await t.client.shutdown();
    });
  }

  it("the shared exercise runs on it: setConsent, identify with traits, flag", async () => {
    const t = createTestClient();
    t.edge.flags = [hero];
    const c = t.client.client({ subject: { accountId: "acct_1" }, consent: [] });
    const v = await exerciseClient(c);
    expect(v).toBe("b");
    await t.client.shutdown();
  });

  it("flag and flagValue read for the bound subject; without personalization they answer the fallback", async () => {
    const t = createTestClient();
    t.edge.flags = [hero];
    const c = t.client.client({ subject: { accountId: "acct_1" }, consent: ["analytics"] });
    expect(await c.flag("checkout_v2", { fallback: "off" })).toBe("off");
    await c.setConsent(["analytics", "personalization"]);
    expect(await c.flag("checkout_v2", { fallback: "off" })).toBe("b");
    expect(await c.flagValue("nope", 4)).toBe(4);
    await t.client.shutdown();
  });

  it("recommend is [] without personalization and alias needs the account id", async () => {
    const t = createTestClient();
    const c = t.client.client({ subject: { anonymousId: "anon_1" }, consent: ["analytics"] });
    expect(await c.recommend({ candidateIds: ["l_1"] })).toEqual([]);
    await expect(c.alias("anon_0")).rejects.toThrow(TypeError);
    await t.client.shutdown();
  });

  it("on() hands back an unsubscriber that does nothing, and the subject-per-call methods are unchanged", async () => {
    const t = createTestClient();
    const c = t.client.client({ subject: { accountId: "acct_1" }, consent: ["analytics"] });
    expect(c.on("consent", () => {})()).toBeUndefined();
    t.edge.flags = [hero];
    expect(await t.client.flag("checkout_v2", "acct_1")).toBe("b");
    await t.client.shutdown();
  });
});
