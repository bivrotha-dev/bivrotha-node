import { expect, it, vi } from "vitest";
import { PreferenceLinks } from "./preferences-ext.js";

const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const links = (f: typeof fetch) =>
  new PreferenceLinks({ baseUrl: "https://e/", propertyId: "p1", apiKey: "sec", fetch: f });

it("setGroup sends the group as a query parameter and consent beside values", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ changed: 1, receiptId: "rc_1" }));
  const r = await links(f).setGroup(
    "email:a@b.c",
    "store/42",
    { channel_email: true },
    { source: "checkout" },
  );
  expect(r.receiptId).toBe("rc_1");
  expect(String(f.mock.calls[0]?.[0])).toBe(
    "https://e/v1/profiles/email%3Aa%40b.c/preferences?group=store%2F42",
  );
  const init = f.mock.calls[0]?.[1];
  expect(init?.method).toBe("PUT");
  expect(JSON.parse(String(init?.body))).toEqual({
    values: { channel_email: true },
    consent: { source: "checkout" },
  });
});

it("unsubscribeToken posts the topic and channel with the server secret", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ url: "https://x/u?token=t", token: "t" }));
  await links(f).unsubscribeToken("account:1", { channel: "email", topic: "promotions" });
  expect(String(f.mock.calls[0]?.[0])).toBe(
    "https://e/v1/profiles/account%3A1/preferences/unsubscribe-token",
  );
  const init = f.mock.calls[0]?.[1];
  expect((init?.headers as Record<string, string>)?.["x-bivrotha-secret"]).toBe("sec");
  expect(JSON.parse(String(init?.body))).toEqual({ channel: "email", topic: "promotions" });
});

it("an error answer throws a typed error", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ error: "server_only" }, 403));
  await expect(links(f).unsubscribeToken("a", { channel: "sms" })).rejects.toMatchObject({
    status: 403,
  });
});

it("resolve and preferencesLink call their routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ send: true }));
  await links(f).resolve({ subject: "account:1", channel: "email", topic: "deals" });
  await links(f).preferencesLink("account:1", { topic: "deals" });
  expect(f.mock.calls.map((c) => String(c[0]))).toEqual([
    "https://e/v1/preferences/resolve",
    "https://e/v1/preferences/links",
  ]);
});
