import { describe, expect, it, vi } from "vitest";
import {
  Bivrotha,
  BivrothaError,
  type ClientOptions,
  checkEvent,
  normalizeContact,
  signWebhook,
  verifyWebhook,
} from "./index.js";

const json = (b: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), { status, headers });
const hdr = (c: unknown[] | undefined, k: string) =>
  ((c?.[1] as RequestInit | undefined)?.headers as Record<string, string> | undefined)?.[k];
const body = (c: unknown[] | undefined) => JSON.parse(String((c?.[1] as RequestInit | undefined)?.body));
const noSleep = async () => {};
type Overrides = { [K in keyof ClientOptions]?: ClientOptions[K] | undefined };
const mk = (f: typeof fetch, o: Overrides = {}) =>
  new Bivrotha({
    baseUrl: "https://e/",
    apiKey: "k",
    consent: ["analytics"],
    fetch: f,
    sleep: noSleep,
    remoteConfig: false,
    flushAt: 1,
    onError: () => {},
    ...o,
  } as ClientOptions);

describe("client", () => {
  it("defaults the base URL from the region", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    await mk(f, { baseUrl: undefined, region: "eu" }).segments.isMember("s", "u");
    expect(String(f.mock.calls[0]?.[0])).toBe("https://edge.eu.bivrotha.com/v1/segments/s/membership/u");
    await mk(f, { baseUrl: undefined }).segments.isMember("s", "u");
    expect(String(f.mock.calls[1]?.[0])).toMatch(/^https:\/\/edge\.bivrotha\.com\//);
  });

  it("retries 5xx with the same idempotency key", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("x", { status: 503 }))
      .mockResolvedValueOnce(json({}));
    const c = mk(f);
    await c.track("purchase", { a: 1 }, { accountId: "u" });
    await c.flush();
    expect(f).toHaveBeenCalledTimes(2);
    const keys = f.mock.calls.map((c) => hdr(c, "idempotency-key"));
    expect(keys[0]).toBe(keys[1]);
    expect(f.mock.calls[0]?.[0]).toBe("https://e/v1/events");
  });

  it("honours Retry-After as the minimum delay", async () => {
    const sleep = vi.fn(noSleep);
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ error: "rate_limited" }, 429, { "retry-after": "2" }))
      .mockResolvedValueOnce(json({}));
    await mk(f, { sleep }).segments.isMember("s", "u");
    expect(sleep.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(2000);
  });

  it("retries network errors and times out", async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(json({}));
    await mk(f).segments.isMember("s", "u");
    expect(f).toHaveBeenCalledTimes(2);
    expect((f.mock.calls[0]?.[1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it("sends a proto-JSON envelope with a UUIDv7 id, context and property-secret headers", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    const c = mk(f, { apiKey: "sec", propertyId: "p1", consent: ["advertising"] });
    await c.track(
      "purchase",
      { a: 1 },
      { accountId: "u" },
      { purpose: "PURPOSE_ADVERTISING", consentRef: "r1", context: { ip: "1.2.3.4", userAgent: "UA", page: { url: "https://x/y" } } },
    );
    await c.flush();
    const b = body(f.mock.calls[0]);
    expect(b.eventId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(b).toMatchObject({
      eventName: "purchase",
      purposes: ["PURPOSE_ADVERTISING"],
      attributes: { a: 1 },
      consentRef: "r1",
      context: { ip: "1.2.3.4", userAgent: "UA", pageUrl: "https://x/y" },
    });
    expect(hdr(f.mock.calls[0], "x-bivrotha-secret")).toBe("sec");
    expect(hdr(f.mock.calls[0], "authorization")).toBeUndefined();
  });

  it("parses the error shape into a typed error", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(
      json(
        { error: "invalid_envelope", message: "bad id", fields: [{ path: "eventId", rule: "uuid_v7" }] },
        400,
        { "x-request-id": "req-1" },
      ),
    );
    const err = await mk(f).segments.isMember("s", "u").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BivrothaError);
    expect(err).toMatchObject({
      status: 400,
      code: "invalid_envelope",
      message: "bad id",
      requestId: "req-1",
      fields: [{ path: "eventId", rule: "uuid_v7" }],
    });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("fetches and caches a client-credentials JWT", async () => {
    const f = vi.fn<typeof fetch>(async (u) =>
      String(u).endsWith("/token") ? json({ access_token: "jwt", expires_in: 600 }) : json({}),
    );
    const c = mk(f, { apiKey: undefined, clientId: "i", clientSecret: "s" });
    await c.batch([{ event: "a" }]);
    await c.recommend({ subject: "u" });
    expect(f.mock.calls.filter((c) => String(c[0]).endsWith("/token"))).toHaveLength(1);
    expect(hdr(f.mock.calls[1], "authorization")).toBe("Bearer jwt");
  });

  it("recommend sends the edge RecommendRequest shape only", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({ items: [{ itemId: "i1", score: 1 }] }));
    const r = await mk(f).recommend({ subject: "u", slot: "shop", catalog: "c", candidateIds: ["i1"], limit: 5 });
    expect(body(f.mock.calls[0])).toEqual({
      subjectId: "u",
      purpose: "PURPOSE_RECOMMENDATIONS",
      candidateIds: ["i1"],
      limit: 5,
    });
    expect(r.items[0]?.itemId).toBe("i1");
  });

  it("identify sends normalised raw contact", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    await mk(f).identify({ accountId: "a", contact: { email: " A@B.COM " } });
    const b = body(f.mock.calls[0]);
    expect(b.eventName).toBe("identify");
    expect(b.subject.identifiers).toEqual([{ kind: "email", value: "a@b.com" }]);
  });

  it("alias links an anonymous id to an account", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    await mk(f).alias("anon-1", "acct-1");
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/identify");
    expect(body(f.mock.calls[0]).subject).toEqual({ propertyIdScoped: "anon-1", accountId: "acct-1" });
  });

  it("features and profile build the query with the short purpose", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({ intent: 1 }));
    const c = mk(f);
    await c.features("s/1", ["interest.*"], { purpose: "PURPOSE_PERSONALIZATION" });
    expect(String(f.mock.calls[0]?.[0])).toContain(
      "/v1/profiles/s%2F1/features?keys=interest.*&purpose=personalization",
    );
    await c.profile("u", { purpose: "personalisation", include: ["interests", "segments"], explain: true });
    expect(String(f.mock.calls[1]?.[0])).toBe(
      "https://e/v1/profiles/u?purpose=personalization&include=interests%2Csegments&explain=1",
    );
  });

  it("profile of an unknown subject is empty, not an error", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({ error: "not_found" }, 404));
    expect(await mk(f).profile("nobody", { purpose: "personalization" })).toEqual({ known: false });
  });

  it("consent set and revoke use the wire purpose form", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    const c = mk(f);
    await c.consent.set("u", ["analytics", "personalisation"], { receipt: "rc" });
    await c.consent.revoke("u", ["analytics"]);
    expect(f.mock.calls[0]?.[1]?.method).toBe("PUT");
    expect(body(f.mock.calls[0])).toEqual({ purposes: ["PURPOSE_ANALYTICS", "PURPOSE_PERSONALIZATION"], receipt: "rc" });
    expect(String(f.mock.calls[1]?.[0])).toBe("https://e/v1/consent/revoke");
    expect(body(f.mock.calls[1])).toEqual({ subject: "u", purposes: ["PURPOSE_ANALYTICS"] });
  });

  it("is fail-closed: sends nothing without consent, only granted purposes after", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = mk(f, { consent: undefined });
    expect(await c.track("x", {})).toBe(false);
    expect(await c.identify({ accountId: "a", contact: { email: "a@b.co" } })).toBe(false);
    expect(await c.batch([{ event: "a" }])).toBe(0);
    expect(await c.preferences.set("u", { size: "M" })).toBe(false);
    await c.flush();
    expect(f).not.toHaveBeenCalled();
    const v = c.withConsent(["PURPOSE_ANALYTICS"]);
    expect(await v.track("x", {})).toBe(true);
    expect(await v.track("x", {}, {}, "advertising")).toBe(false);
    expect(await v.batch([{ event: "a" }, { event: "b", purpose: "advertising" }])).toBe(1);
    await v.flush();
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("rejects unknown purposes", () => {
    const f = vi.fn<typeof fetch>();
    // @ts-expect-error not a purpose
    expect(() => mk(f).withConsent(["analytcs"])).toThrow(/unknown purpose/);
  });

  it("requires credentials unless disabled", () => {
    expect(() => new Bivrotha({ baseUrl: "x" })).toThrow();
    expect(() => new Bivrotha({ disabled: true })).not.toThrow();
  });

  it("disabled mode accepts calls and sends nothing", async () => {
    const f = vi.fn<typeof fetch>();
    const c = mk(f, { disabled: true });
    expect(await c.track("x", {})).toBe(true);
    expect(await c.profile("u", { purpose: "personalization" })).toEqual({ known: false });
    expect(await c.flag("f", "u")).toBe("control");
    await c.shutdown();
    expect(f).not.toHaveBeenCalled();
  });

  it("beforeSend can edit or drop events", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    const c = mk(f, {
      beforeSend: (e) => (e.eventName === "drop" ? null : { ...e, attributes: { ...e.attributes, tagged: true } }),
    });
    await c.track("drop", {});
    await c.track("keep", {});
    await c.flush();
    expect(f).toHaveBeenCalledTimes(1);
    expect(body(f.mock.calls[0]).attributes).toEqual({ tagged: true });
  });

  it("forRequest carries subject and context to every call", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    const r = mk(f).forRequest({ subject: { anonymousId: "a1" }, context: { ip: "9.9.9.9" } });
    await r.track("x", {});
    await r.flush();
    expect(body(f.mock.calls[0])).toMatchObject({ subject: { propertyIdScoped: "a1" }, context: { ip: "9.9.9.9" } });
  });
});

describe("tracking plan", () => {
  const plan = {
    signup: { required: ["plan"], properties: { plan: "string" as const, seats: "number" as const } },
  };
  it("checkEvent reports problems", () => {
    expect(checkEvent(plan, "signup", { plan: "free" })).toEqual([]);
    expect(checkEvent(plan, "signup", { seats: "2" })).toEqual(["plan: required", "seats: expected number, got string"]);
    expect(checkEvent(plan, "nope", {})).toEqual(['unknown event "nope"']);
  });
  it("validate: throw rejects bad events", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    const c = mk(f, { trackingPlan: plan, validate: "throw" });
    await expect(c.track("signup", {})).rejects.toMatchObject({ code: "invalid_event" });
  });
});

it("normalizeContact", () => {
  expect(normalizeContact({ phone: "+1 (415) 555-0100" }).phone).toBe("+14155550100");
});

describe("webhook", () => {
  it("verifies, rejects tamper and stale", async () => {
    const h = await signWebhook("sec", "{}", 1000);
    expect(await verifyWebhook("sec", "{}", h, { now: 1100 })).toBe(true);
    expect(await verifyWebhook("sec", "{ }", h, { now: 1100 })).toBe(false);
    expect(await verifyWebhook("other", "{}", h, { now: 1100 })).toBe(false);
    expect(await verifyWebhook("sec", "{}", h, { now: 5000 })).toBe(false);
    expect(await verifyWebhook("sec", "{}", "garbage")).toBe(false);
  });
});

describe("bvk_ keys", () => {
  it("require a propertyId", () => {
    expect(() => new Bivrotha({ baseUrl: "https://e", apiKey: "bvk_x" })).toThrow(/propertyId/);
  });
});
