import { describe, expect, it, vi } from "vitest";
import { express, nextRequest, parseConsent, parseCookies, requestState } from "./middleware.js";
import { createTestClient } from "./testing.js";

describe("middleware", () => {
  it("parses cookies and consent forms, ignoring unknown purposes", () => {
    expect(parseCookies("a=1; b=%5B%22x%22%5D; a=2")).toEqual({ a: "1", b: '["x"]' });
    expect(parseConsent("analytics,PURPOSE_ADVERTISING,bogus")).toEqual([
      "analytics",
      "advertising",
    ]);
    expect(parseConsent('["personalisation"]')).toEqual(["personalization"]);
    expect(parseConsent("[broken")).toEqual([]);
    expect(parseConsent(undefined)).toEqual([]);
  });

  it("requestState reads IP, UA, locale and the anonymous id", () => {
    const h: Record<string, string> = {
      cookie: "bvr_consent=analytics; bvr_aid=anon-1",
      "x-forwarded-for": "1.1.1.1, 10.0.0.1",
      "user-agent": "UA",
      "accept-language": "en-GB,en;q=0.8",
    };
    const s = requestState((n) => h[n], {}, "10.0.0.9", "https://x/p");
    expect(s).toEqual({
      consent: ["analytics"],
      subject: { anonymousId: "anon-1" },
      context: { ip: "1.1.1.1", userAgent: "UA", locale: "en-GB", page: { url: "https://x/p" } },
    });
    expect(requestState((n) => h[n], { trustProxy: false }, "10.0.0.9").context.ip).toBe(
      "10.0.0.9",
    );
  });

  it("express attaches a per-request client that is fail-closed without the cookie", async () => {
    const t = createTestClient();
    const mw = express(t.client);
    const req: { headers: Record<string, string>; bivrotha?: unknown } = {
      headers: { cookie: "bvr_consent=analytics" },
    };
    const next = vi.fn();
    mw(req, {}, next);
    expect(next).toHaveBeenCalled();
    const bv = req.bivrotha as typeof t.client;
    expect(await bv.track("x", {})).toBe(true);
    expect(await bv.track("y", {}, {}, "advertising")).toBe(false);
    const empty: { headers: Record<string, string>; bivrotha?: unknown } = { headers: {} };
    mw(empty, {}, next);
    expect(await (empty.bivrotha as typeof t.client).track("z", {})).toBe(false);
    await t.expectTracked("x");
  });

  it("nextRequest works with a Fetch Request", async () => {
    const t = createTestClient();
    const req = new Request("https://x/a", {
      headers: { cookie: "bvr_consent=analytics", "x-real-ip": "2.2.2.2" },
    });
    await nextRequest(t.client, req).track("viewed", {});
    const e = await t.expectTracked("viewed");
    expect(e.context).toMatchObject({ ip: "2.2.2.2", pageUrl: "https://x/a" });
  });

  describe("cookie names (DX-4, DX-Q2)", () => {
    const state = (cookie: string, o = {}) =>
      requestState((n) => (n === "cookie" ? cookie : undefined), o);

    it("reads bvr_consent and bvr_aid with no options", () => {
      const s = state("bvr_consent=analytics; bvr_aid=a1");
      expect(s.consent).toEqual(["analytics"]);
      expect(s.subject).toEqual({ anonymousId: "a1" });
    });

    it("still reads the old names when the options are not set", () => {
      const s = state("bv_consent=analytics; bv_aid=old");
      expect(s.consent).toEqual(["analytics"]);
      expect(s.subject).toEqual({ anonymousId: "old" });
    });

    it("the new names win when both are present", () => {
      const s = state("bv_consent=advertising; bv_aid=old; bvr_consent=analytics; bvr_aid=new");
      expect(s.consent).toEqual(["analytics"]);
      expect(s.subject).toEqual({ anonymousId: "new" });
    });

    it("an explicit option names the cookie exactly, with no fallback", () => {
      const o = { consentCookie: "my_consent", anonymousIdCookie: "my_aid" };
      expect(state("bvr_consent=analytics; bvr_aid=a1", o).consent).toEqual([]);
      expect(state("bvr_consent=analytics; bvr_aid=a1", o).subject).toEqual({});
      const s = state("my_consent=analytics; my_aid=m1", o);
      expect(s.consent).toEqual(["analytics"]);
      expect(s.subject).toEqual({ anonymousId: "m1" });
    });

    it("takes the cookie header the browser SDK writes (commas readable or %2C)", () => {
      for (const c of [
        "bvr_aid=a1; bvr_consent=analytics,personalization",
        "bvr_aid=a1; bvr_consent=analytics%2Cpersonalization",
      ])
        expect(state(c).consent).toEqual(["analytics", "personalization"]);
    });

    it("a request with the browser's cookies sends one event; without consent, none", async () => {
      const t = createTestClient();
      const mw = express(t.client);
      const granted: { headers: Record<string, string>; bivrotha?: unknown } = {
        headers: { cookie: "bvr_aid=a1; bvr_consent=analytics" },
      };
      mw(granted, {}, () => {});
      expect(await (granted.bivrotha as typeof t.client).track("page_view", {})).toBe(true);
      const e = await t.expectTracked("page_view");
      expect(e.subject).toMatchObject({ propertyIdScoped: "a1" });
      const revoked: { headers: Record<string, string>; bivrotha?: unknown } = {
        headers: { cookie: "bvr_aid=a1" },
      };
      mw(revoked, {}, () => {});
      expect(await (revoked.bivrotha as typeof t.client).track("page_view2", {})).toBe(false);
    });
  });
});
