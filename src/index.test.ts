import { describe, expect, it, vi } from "vitest";
import { Bivrotha, normalizeContact, signWebhook, verifyWebhook } from "./index.js";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const hdr = (c: unknown[] | undefined, k: string) =>
  ((c?.[1] as RequestInit | undefined)?.headers as Record<string, string> | undefined)?.[k];
const noSleep = async () => {};

describe("client", () => {
  it("retries 5xx with the same idempotency key", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("x", { status: 503 }))
      .mockResolvedValueOnce(json({}));
    const c = new Bivrotha({
      baseUrl: "https://e/",
      apiKey: "k",
      consent: ["analytics"],
      fetch: f,
      sleep: noSleep,
    });
    await c.track("purchase", { a: 1 }, { accountId: "u" });
    expect(f).toHaveBeenCalledTimes(2);
    const keys = f.mock.calls.map((c) => hdr(c, "idempotency-key"));
    expect(keys[0]).toBe(keys[1]);
    expect(f.mock.calls[0]?.[0]).toBe("https://e/v1/events");
  });

  it("sends a proto-JSON envelope with a UUIDv7 id and property-secret headers", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    const c = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "sec",
      propertyId: "p1",
      consent: ["advertising"],
      fetch: f,
    });
    await c.track("purchase", { a: 1 }, { accountId: "u" }, "advertising");
    const b = JSON.parse(String(f.mock.calls[0]?.[1]?.body));
    expect(b.eventId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(b).toMatchObject({
      eventName: "purchase",
      purposes: ["PURPOSE_ADVERTISING"],
      attributes: { a: 1 },
    });
    expect(hdr(f.mock.calls[0], "x-bivrotha-secret")).toBe("sec");
    expect(hdr(f.mock.calls[0], "authorization")).toBeUndefined();
  });

  it("does not retry 4xx", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(new Response("bad", { status: 400 }));
    const c = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      consent: ["analytics"],
      fetch: f,
      sleep: noSleep,
    });
    await expect(c.track("x", {})).rejects.toMatchObject({ status: 400 });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("fetches and caches a client-credentials JWT", async () => {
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
    await c.recommend({ slot: "s", catalog: "c" });
    expect(f.mock.calls.filter((c) => String(c[0]).endsWith("/token"))).toHaveLength(1);
    expect(hdr(f.mock.calls[1], "authorization")).toBe("Bearer jwt");
  });

  it("asks the configured tokenUrl for the client-credentials JWT (C7)", async () => {
    const f = vi.fn<typeof fetch>(async (u) =>
      String(u).includes("/api/oauth/token") ? json({ access_token: "jwt", expires_in: 600 }) : json({}),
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

  it("identify sends normalised raw contact", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f });
    await c.identify({ accountId: "a", contact: { email: " A@B.COM " } });
    const b = JSON.parse(String(f.mock.calls[0]?.[1]?.body));
    expect(b.eventName).toBe("identify");
    expect(b.subject.identifiers).toEqual([{ kind: "email", value: "a@b.com" }]);
  });

  it("recommend posts the one body to the edge", async () => {
    const res = { recId: "r1", catalog: "shop", strategy: "for_you", personalized: true, items: [] };
    const f = vi.fn<typeof fetch>().mockResolvedValue(json(res));
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f });
    const body = { subject: "s1", slot: "home", strategy: "similar", itemId: "a" } as const;
    expect(await c.recommend(body)).toEqual(res);
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/recommend");
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual(body);
  });

  it("features builds the query", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({ intent: 1 }));
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f });
    await c.features("s/1", ["interest.*"], { purpose: "personalization" });
    expect(String(f.mock.calls[0]?.[0])).toContain("/v1/profiles/s%2F1/features?keys=interest.*");
  });

  it("is fail-closed: sends nothing without consent, only granted purposes after", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f });
    expect(await c.track("x", {})).toBe(false);
    expect(await c.identify({ accountId: "a", contact: { email: "a@b.co" } })).toBe(false);
    expect(await c.batch([{ event: "a" }])).toBe(0);
    expect(f).not.toHaveBeenCalled();
    const v = c.withConsent(["PURPOSE_ANALYTICS"]);
    expect(await v.track("x", {})).toBe(true);
    expect(await v.track("x", {}, {}, "advertising")).toBe(false);
    expect(await v.batch([{ event: "a" }, { event: "b", purpose: "advertising" }])).toBe(1);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("requires credentials", () => {
    expect(() => new Bivrotha({ baseUrl: "x" })).toThrow();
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
    expect(() => new Bivrotha({ baseUrl: "https://e", apiKey: "bvk_x" })).toThrow(/propertyId/);
  });
});

describe("consent", () => {
  it("accepts both purpose forms and aliases for the consent gate and the envelope", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({}));
    const c = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      consent: ["PURPOSE_PERSONALIZATION"],
      fetch: f,
    });
    expect(await c.track("x", {}, { accountId: "u" }, "personalisation")).toBe(true);
    const sent = JSON.parse(String(f.mock.calls[0]?.[1]?.body));
    expect(sent.purposes).toEqual(["PURPOSE_PERSONALIZATION"]);
    expect(await c.track("x", {}, { accountId: "u" }, "advertising")).toBe(false);
  });

  it("reads, sets and revokes stored consent", async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(json({ status: "accepted", effects: [] }));
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "sec", propertyId: "p1", fetch: f });
    await c.getConsent("a b");
    await c.setConsent("u1", { grant: ["analytics"], deny: ["PURPOSE_ADVERTISING"] });
    await c.revokeConsent("u1", { purposes: ["advertising"], erase: true });
    expect(f.mock.calls.map((x) => [x[1]?.method, x[0]])).toEqual([
      ["GET", "https://e/v1/consent/a%20b"],
      ["PUT", "https://e/v1/consent/u1"],
      ["POST", "https://e/v1/consent/revoke"],
    ]);
    expect(JSON.parse(String(f.mock.calls[2]?.[1]?.body))).toEqual({
      subject: "u1",
      purposes: ["advertising"],
      erase: true,
    });
  });
});
