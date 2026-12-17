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
      cookie: "bv_consent=analytics; bv_aid=anon-1",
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
      headers: { cookie: "bv_consent=analytics" },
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
      headers: { cookie: "bv_consent=analytics", "x-real-ip": "2.2.2.2" },
    });
    await nextRequest(t.client, req).track("viewed", {});
    const e = await t.expectTracked("viewed");
    expect(e.context).toMatchObject({ ip: "2.2.2.2", pageUrl: "https://x/a" });
  });
});
