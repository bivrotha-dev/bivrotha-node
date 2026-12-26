import { describe, expect, it, vi } from "vitest";
import {
  AliasConflictError,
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
const body = (c: unknown[] | undefined) =>
  JSON.parse(String((c?.[1] as RequestInit | undefined)?.body));
const noSleep = async (_ms: number) => {};
type Overrides = { [K in keyof ClientOptions]?: ClientOptions[K] | undefined };
const mk = (f: typeof fetch, o: Overrides = {}) =>
  new Bivrotha({
    baseUrl: "https://e/",
    apiKey: "bvk_k",
    propertyId: "p",
    consent: ["analytics"],
    fetch: f,
    sleep: noSleep,
    remoteConfig: false,
    flushAt: 1,
    onError: () => {},
    ...o,
  } as ClientOptions);

describe("client", () => {
  it("sends apiVersion as the API-Version header (DX-85), and nothing without it", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    await mk(f, { apiVersion: "2026-12-19" }).segments.isMember("s", "u");
    await mk(f).segments.isMember("s", "u");
    expect(hdr(f.mock.calls[0], "api-version")).toBe("2026-12-19");
    expect(hdr(f.mock.calls[1], "api-version")).toBeUndefined();
  });

  it("defaults the base URL from the region", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async (u) =>
        String(u).endsWith("/v1/status")
          ? json({ endpoints: { eu: "https://edge-eu.bivrotha.com" } })
          : json({}),
      );
    await mk(f, { baseUrl: undefined, region: "eu" }).segments.isMember("s", "u");
    expect(String(f.mock.calls[0]?.[0])).toBe("https://edge.bivrotha.com/v1/status");
    expect(String(f.mock.calls[1]?.[0])).toBe(
      "https://edge-eu.bivrotha.com/v1/audiences/s/members/u",
    );
    await mk(f, { baseUrl: undefined }).segments.isMember("s", "u");
    expect(String(f.mock.calls[2]?.[0])).toMatch(/^https:\/\/edge\.bivrotha\.com\//);
  });

  it("checkMembers sends up to 1,000 distinct subjects per call and sums the answers (AJ-19)", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async (_u, init) => {
      const n = (JSON.parse(String(init?.body)) as { subjects: string[] }).subjects.length;
      return json({
        audienceId: "a",
        checked: n,
        members: [{ subject: "s0", enteredAt: "2026-12-01T00:00:00Z" }],
        denied: 1,
      });
    });
    const subjects = Array.from({ length: 2500 }, (_, i) => `s${i}`);
    const r = await mk(f).segments.checkMembers("a", [...subjects, "s1"]);
    expect(f).toHaveBeenCalledTimes(3);
    expect(String(f.mock.calls[0]?.[0])).toContain("/v1/audiences/a/members:check");
    expect(r).toMatchObject({ audienceId: "a", checked: 2500, denied: 3 });
    expect(r.members).toHaveLength(3);
  });

  it("a region that is not live warns once and uses the default host", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ endpoints: {} }));
    const warn = vi.fn();
    const bv = mk(f, { baseUrl: undefined, region: "eu", logger: { warn } as never });
    await bv.segments.isMember("s", "u");
    await bv.segments.isMember("s", "u");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('region "eu" is not live');
    expect(f.mock.calls.filter((c) => String(c[0]).endsWith("/v1/status"))).toHaveLength(1);
    expect(String(f.mock.calls[1]?.[0])).toBe("https://edge.bivrotha.com/v1/audiences/s/members/u");
  });

  it("an explicit base URL wins over the region and reads no status", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    await mk(f, { baseUrl: "https://collect.example.com", region: "eu" }).segments.isMember(
      "s",
      "u",
    );
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(f.mock.calls[0]?.[0])).toMatch(/^https:\/\/collect\.example\.com\//);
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

  it("does not retry a 5xx whose body says retryable false (DX-81)", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ error: "internal", retryable: false }, 500))
      .mockResolvedValueOnce(json({}));
    await expect(mk(f).segments.isMember("s", "u")).rejects.toMatchObject({ code: "internal" });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("waits the body's retryAfter before retrying a 429 (DX-81)", async () => {
    const sleep = vi.fn(noSleep);
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ error: "rate_limited", retryable: true, retryAfter: 3 }, 429))
      .mockResolvedValueOnce(json({}));
    await mk(f, { sleep }).segments.isMember("s", "u");
    expect(sleep.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(3000);
  });

  it("retries network errors and times out", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(json({}));
    await mk(f).segments.isMember("s", "u");
    expect(f).toHaveBeenCalledTimes(2);
    expect((f.mock.calls[0]?.[1] as RequestInit)?.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends a proto-JSON envelope with a UUIDv7 id, context and property-secret headers", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = mk(f, { apiKey: "sec", propertyId: "p1", consent: ["advertising"] });
    await c.track(
      "purchase",
      { a: 1 },
      { accountId: "u" },
      {
        purpose: "PURPOSE_ADVERTISING",
        consentRef: "r1",
        context: { ip: "1.2.3.4", userAgent: "UA", page: { url: "https://x/y" } },
      },
    );
    await c.flush();
    const b = body(f.mock.calls[0]);
    expect(b.eventId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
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
        {
          error: "invalid_envelope",
          message: "bad id",
          fields: [{ path: "eventId", rule: "uuid_v7" }],
        },
        400,
        { "x-request-id": "req-1" },
      ),
    );
    const err = await mk(f)
      .segments.isMember("s", "u")
      .catch((e: unknown) => e);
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
    const c = mk(f, { apiKey: undefined, propertyId: undefined, clientId: "i", clientSecret: "s" });
    await c.batch([{ event: "a" }]);
    await c.recommend({ subject: "u" });
    expect(f.mock.calls.filter((c) => String(c[0]).endsWith("/token"))).toHaveLength(1);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://app.bivrotha.com/api/oauth/token");
    expect(hdr(f.mock.calls[1], "authorization")).toBe("Bearer jwt");
  });

  it("asks the configured tokenUrl for the client-credentials JWT (C7)", async () => {
    const f = vi.fn<typeof fetch>(async (u) =>
      String(u).includes("/api/oauth/token")
        ? json({ access_token: "jwt", expires_in: 600 })
        : json({}),
    );
    const c = new Bivrotha({
      baseUrl: "https://e",
      clientId: "i",
      clientSecret: "s",
      tokenUrl: "https://app.example/api/oauth/token",
      consent: ["analytics"],
      fetch: f,
      sleep: noSleep,
    });
    await c.batch([{ event: "a" }]);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://app.example/api/oauth/token");
    expect(hdr(f.mock.calls[1], "authorization")).toBe("Bearer jwt");
  });

  it("defaults the token endpoint to the management app, not the edge (C7)", async () => {
    const f = vi.fn<typeof fetch>(async (u) =>
      String(u).endsWith("/token") ? json({ access_token: "jwt", expires_in: 600 }) : json({}),
    );
    const c = new Bivrotha({
      baseUrl: "https://e",
      clientId: "i",
      clientSecret: "s",
      consent: ["analytics"],
      fetch: f,
      sleep: noSleep,
    });
    await c.batch([{ event: "a" }]);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://app.bivrotha.com/api/oauth/token");
  });

  it("identify sends normalised raw contact", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    await mk(f).identify({ accountId: "a", contact: { email: " A@B.COM " } });
    const b = body(f.mock.calls[0]);
    expect(b.eventName).toBe("identify");
    expect(b.subject.identifiers).toEqual([{ kind: "email", value: "a@b.com" }]);
  });

  it("identify carries the consent evidence and the declared answers", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    await mk(f).identify({
      accountId: "a",
      consent: { purposes: { analytics: "granted" } },
      declared: { sizes: ["M"] },
    });
    const b = body(f.mock.calls[0]);
    expect(b.consent).toEqual({ purposes: { analytics: "granted" } });
    expect(b.declared).toEqual({ sizes: ["M"] });
    expect(b.subject.consent).toBeUndefined();
  });

  it("recommend posts the one body to the edge", async () => {
    const res = {
      recId: "r1",
      catalog: "shop",
      strategy: "for_you",
      personalized: true,
      items: [],
    };
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(res));
    const c = new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "k",
      consent: ["analytics"],
      fetch: f,
    });
    const body = { subject: "s1", slot: "home", strategy: "similar", itemId: "a" } as const;
    expect(await c.recommend(body)).toEqual(res);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/recommend");
    // plus the deadline the client asks the edge for: its own 1000 ms less 50 (RC-77)
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({ ...body, timeoutMs: 950 });
  });

  it("alias posts to /v1/alias and returns the merge result (ID-2)", async () => {
    const r = { profileId: "p1", merged: true, accountWasKnown: true, eventsMoved: 18 };
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(r));
    expect(await mk(f, { consent: ["personalization"] }).alias("anon-1", "acct-1")).toEqual(r);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/alias");
    expect(body(f.mock.calls[0])).toEqual({ anonymousId: "anon-1", accountId: "acct-1" });
  });

  it("alias needs personalization consent by default, not analytics (EV-89)", async () => {
    const f = vi.fn<typeof fetch>();
    expect(await mk(f, { consent: ["analytics"] }).alias("anon-1", "acct-1")).toBeNull();
    expect(f).not.toHaveBeenCalled();
    // an explicit purpose still sets the local gate
    f.mockImplementation(async () => json({ profileId: "p1" }));
    await mk(f, { consent: ["analytics"] }).alias("anon-1", "acct-1", "analytics");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("alias resolves null without consent and sends nothing", async () => {
    const f = vi.fn<typeof fetch>();
    const c = new Bivrotha({ baseUrl: "https://e", remoteConfig: false, apiKey: "k", fetch: f });
    expect(await c.alias("anon-1", "acct-1")).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it("a 409 from alias is an AliasConflictError with the ids and the reason", async () => {
    const details = {
      conflictId: "c_4",
      reason: "shared_device",
      accounts: ["u-1", "u-3"],
      profiles: ["p1"],
    };
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        json({ error: "identity_conflict", message: "shared device", details }, 409),
      );
    const err = await mk(f, { consent: ["personalization"] })
      .alias("s-1", "u-3")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AliasConflictError);
    expect(err).toMatchObject({ status: 409, code: "identity_conflict", details });
  });

  it("aliasBatch sends the pairs with ISO times and returns the rows", async () => {
    const res = {
      results: [{ index: 0, status: "linked", profileId: "p1" }],
      counts: { merged: 0, linked: 1, noop: 0, denied: 0, conflict: 0, frozen: 0, invalid: 0 },
      dryRun: true,
    };
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(res));
    const c = mk(f, { consent: ["personalization"] });
    const out = await c.aliasBatch(
      [{ anonymousId: "s-1", accountId: "u-1", observedAt: new Date("2025-03-01T10:00:00Z") }],
      { dryRun: true },
    );
    expect(out).toEqual(res);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/alias/batch");
    expect(body(f.mock.calls[0])).toEqual({
      pairs: [{ anonymousId: "s-1", accountId: "u-1", observedAt: "2025-03-01T10:00:00.000Z" }],
      dryRun: true,
    });
  });

  it("aliasBatch sends 1000 pairs per request and numbers the rows over the whole list", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async (_u, init) => {
      const n = (JSON.parse(String(init?.body)) as { pairs: unknown[] }).pairs.length;
      return json({
        results: Array.from({ length: n }, (_, index) => ({ index, status: "linked" })),
        counts: { merged: 0, linked: n, noop: 0, denied: 0, conflict: 0, frozen: 0, invalid: 0 },
        dryRun: false,
      });
    });
    const pairs = Array.from({ length: 2500 }, (_, i) => ({
      anonymousId: `s-${i}`,
      accountId: `u-${i}`,
    }));
    const out = await mk(f, { consent: ["personalization"] }).aliasBatch(pairs);
    expect(f).toHaveBeenCalledTimes(3);
    expect(out?.results.map((r) => r.index)).toEqual(pairs.map((_, i) => i));
    expect(out?.counts.linked).toBe(2500);
  });

  it("aliasBatch needs personalization consent and an empty list sends nothing", async () => {
    const f = vi.fn<typeof fetch>();
    expect(await mk(f).aliasBatch([{ anonymousId: "a", accountId: "b" }])).toBeNull();
    const out = await mk(f, { consent: ["personalization"] }).aliasBatch([]);
    expect(out?.results).toEqual([]);
    expect(f).not.toHaveBeenCalled();
  });

  it("events.get returns the edge's {event, clientId, requestId} shape (P0-3)", async () => {
    const res = { event: { id: "e1", status: "quarantined", reason: "bot" }, requestId: "r" };
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(res));
    const fate = await mk(f).events.get("e1");
    expect(fate.event.status).toBe("quarantined");
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/events/e1");
  });

  it("features and profile build the query with the short purpose", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ intent: 1 }));
    const c = mk(f);
    await c.features("s/1", ["affinity:*"], { purpose: "PURPOSE_PERSONALIZATION" });
    expect(String(f.mock.calls[0]?.[0])).toContain(
      "/v1/profiles/s%2F1/features?keys=affinity%3A*&purpose=personalization",
    );
    await c.profile("u", {
      purpose: "personalisation",
      include: ["interests", "segments"],
      explain: true,
    });
    expect(String(f.mock.calls[1]?.[0])).toBe(
      "https://e/v1/profiles/u?purpose=personalization&include=interests%2Csegments&explain=1",
    );
  });

  it("profile of an unknown subject is empty, not an error", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => json({ error: "not_found" }, 404));
    expect(await mk(f).profile("nobody", { purpose: "personalization" })).toEqual({ known: false });
  });

  it("consent set and revoke use the wire purpose form", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = mk(f);
    await c.consent.set("u", ["analytics", "personalisation"], { noticeVersion: "v1" });
    await c.consent.revoke("u", ["analytics"]);
    expect(f.mock.calls[0]?.[1]?.method).toBe("PUT");
    expect(body(f.mock.calls[0])).toEqual({
      grant: ["PURPOSE_ANALYTICS", "PURPOSE_PERSONALIZATION"],
      noticeVersion: "v1",
    });
    expect(String(f.mock.calls[1]?.[0])).toBe("https://e/v1/consent/revoke");
    expect(body(f.mock.calls[1])).toEqual({ subject: "u", purposes: ["PURPOSE_ANALYTICS"] });
  });

  it("consent get returns the person-level state", async () => {
    const state = {
      subject: "account:a",
      ids: ["account:a", "anon:b"],
      found: true,
      purposes: ["analytics"],
      denied: ["advertising"],
      answers: [
        {
          scope: "analytics",
          purposes: ["analytics"],
          value: "granted",
          subjectRef: "anon:b",
          changeId: "c1",
          source: "banner",
          appliesTo: "org",
        },
      ],
      receipts: [],
    };
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(state));
    const got = await mk(f).consent.get("account:a");
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/consent/account%3Aa");
    expect(got.ids).toEqual(["account:a", "anon:b"]);
    expect(got.denied).toEqual(["advertising"]);
    expect(got.answers[0]?.subjectRef).toBe("anon:b");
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
    await c.shutdown();
    expect(f).not.toHaveBeenCalled();
  });

  it("beforeSend can edit or drop events", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = mk(f, {
      beforeSend: (e) =>
        e.eventName === "drop" ? null : { ...e, attributes: { ...e.attributes, tagged: true } },
    });
    await c.track("drop", {});
    await c.track("keep", {});
    await c.flush();
    expect(f).toHaveBeenCalledTimes(1);
    expect(body(f.mock.calls[0]).attributes).toEqual({ tagged: true });
  });

  it("forRequest carries subject and context to every call", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const r = mk(f).forRequest({ subject: { anonymousId: "a1" }, context: { ip: "9.9.9.9" } });
    await r.track("x", {});
    await r.flush();
    expect(body(f.mock.calls[0])).toMatchObject({
      subject: { propertyIdScoped: "a1" },
      context: { ip: "9.9.9.9" },
    });
  });
});

describe("tracking plan", () => {
  const plan = {
    signup: {
      required: ["plan"],
      properties: { plan: "string" as const, seats: "number" as const },
    },
  };
  it("checkEvent reports problems", () => {
    expect(checkEvent(plan, "signup", { plan: "free" })).toEqual([]);
    expect(checkEvent(plan, "signup", { seats: "2" })).toEqual([
      "plan: required",
      "seats: expected number, got string",
    ]);
    expect(checkEvent(plan, "nope", {})).toEqual(['unknown event "nope"']);
  });
  it("validate: throw rejects bad events", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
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
  it("accepts either secret during a rotation", async () => {
    const old = await signWebhook("old", "{}", 1000);
    const h = `${await signWebhook("new", "{}", 1000)},${old.split(",")[1]}`;
    expect(await verifyWebhook("new", "{}", h, { now: 1000 })).toBe(true);
    expect(await verifyWebhook("old", "{}", h, { now: 1000 })).toBe(true);
    expect(await verifyWebhook("other", "{}", h, { now: 1000 })).toBe(false);
  });
});

describe("bvk_ keys", () => {
  it("require a propertyId", () => {
    expect(
      () => new Bivrotha({ baseUrl: "https://e", remoteConfig: false, apiKey: "bvk_x" }),
    ).toThrow(/propertyId/);
  });
});

describe("consent", () => {
  it("accepts both purpose forms and aliases for the consent gate and the envelope", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      consent: ["PURPOSE_PERSONALIZATION"],
      fetch: f,
    });
    expect(await c.track("x", {}, { accountId: "u" }, "personalisation")).toBe(true);
    await c.flush(); // track is queued
    const sent = JSON.parse(String(f.mock.calls.find((x) => x[1]?.body)?.[1]?.body));
    expect(sent.purposes ?? sent.events?.[0]?.purposes).toEqual(["PURPOSE_PERSONALIZATION"]);
    expect(await c.track("x", {}, { accountId: "u" }, "advertising")).toBe(false);
  });

  it("reads, sets and revokes stored consent", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => json({ status: "accepted", effects: [] }));
    const c = new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "sec",
      propertyId: "p1",
      fetch: f,
    });
    await c.consent.get("a b");
    await c.consent.set("u1", ["analytics"], { deny: ["PURPOSE_ADVERTISING"] });
    await c.consent.revoke("u1", ["advertising"], { erase: true });
    expect(f.mock.calls.map((x) => [x[1]?.method, x[0]])).toEqual([
      ["GET", "https://e/v1/consent/a%20b"],
      ["PUT", "https://e/v1/consent/u1"],
      ["POST", "https://e/v1/consent/revoke"],
    ]);
    expect(JSON.parse(String(f.mock.calls[2]?.[1]?.body))).toEqual({
      subject: "u1",
      purposes: ["PURPOSE_ADVERTISING"],
      erase: true,
    });
  });
});

describe("changeStream", () => {
  const sse = (s: string) => new Response(s, { headers: { "content-type": "text/event-stream" } });
  it("yields changes and reconnects from the last id", async () => {
    const ch = (id: number) => JSON.stringify({ id, subject: "u", kind: "score_moved" });
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(sse(`id: 1\nevent: change\ndata: ${ch(1)}\n\n: keep-alive\n\n`))
      .mockResolvedValueOnce(
        sse(`event: error\ndata: {}\n\nid: 2\nevent: change\ndata: ${ch(2)}\n\n`),
      );
    const ids: number[] = [];
    for await (const c of mk(f).changeStream({ subject: "u" })) {
      ids.push(c.id);
      if (ids.length === 2) break;
    }
    expect(ids).toEqual([1, 2]);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/profiles/changes/stream?subject=u");
    expect(String(f.mock.calls[1]?.[0])).toContain("after=1");
    expect(hdr(f.mock.calls[0], "accept")).toBe("text/event-stream");
  });
  it("throws on a 403 instead of reconnecting", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({ error: "server_only" }, 403));
    await expect(mk(f).changeStream().next()).rejects.toBeInstanceOf(BivrothaError);
  });
  it("sends the kinds it was asked for, on the feed and on the stream (CS-22)", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => json({ changes: [], next: "0" }));
    await mk(f).changes({ subject: "acct-9", kinds: ["consent_changed", "preference_changed"] });
    expect(String(f.mock.calls[0]?.[0])).toBe(
      "https://e/v1/profiles/changes?kinds=consent_changed%2Cpreference_changed&subject=acct-9",
    );
    await mk(f).changes({});
    expect(String(f.mock.calls[1]?.[0])).not.toContain("kinds");
    const ch = JSON.stringify({ id: 7, subject: "acct-9", kind: "consent_changed", detail: {} });
    const g = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(`id: 7\nevent: change\ndata: ${ch}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      }),
    );
    for await (const c of mk(g).changeStream({ kinds: ["consent_changed"] })) {
      expect(c.kind).toBe("consent_changed");
      break;
    }
    expect(String(g.mock.calls[0]?.[0])).toBe(
      "https://e/v1/profiles/changes/stream?kinds=consent_changed",
    );
  });
});
