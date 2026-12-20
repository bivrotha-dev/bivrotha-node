import { describe, expect, it, vi } from "vitest";
import { Bivrotha, type ProfileChange, profileQuery, type WebhookChange } from "./index.js";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const client = (f: typeof fetch) =>
  new Bivrotha({
    baseUrl: "https://e",
    apiKey: "sec",
    propertyId: "p1",
    remoteConfig: false,
    fetch: f,
    sleep: async () => {},
  });

describe("profile calls", () => {
  it("profile() builds the lookup query and escapes the subject", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ known: false }));
    const d = await client(f).profile("account:a/1", {
      include: ["interests", "segments"],
      keys: ["interest.*"],
      explain: true,
    });
    expect(d.known).toBe(false);
    const url = String(f.mock.calls[0]?.[0]);
    expect(url).toContain("/v1/profiles/account%3Aa%2F1?");
    const q = new URL(url).searchParams;
    expect(q.get("purpose")).toBe("personalization");
    expect(q.get("include")).toBe("interests,segments");
    expect(q.get("keys")).toBe("interest.*");
    expect(q.get("explain")).toBe("1");
  });

  it("profile() asks for display explanations in a locale (MK-98)", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ known: false }));
    await client(f).profile("u7", { explain: "display", locale: "es" });
    const q = new URL(String(f.mock.calls[0]?.[0])).searchParams;
    expect(q.get("explain")).toBe("display");
    expect(q.get("locale")).toBe("es");
  });

  it("preferences use PUT and DELETE on the same path", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = client(f).withConsent(["personalization"]); // stated preferences need the purpose
    await c.preferences.set("anon-1", { size: ["M"], brand: null });
    await c.preferences.clear("anon-1");
    expect(f.mock.calls[0]?.[1]?.method).toBe("PUT");
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
      values: { size: ["M"], brand: null },
    });
    expect(f.mock.calls[1]?.[1]?.method).toBe("DELETE");
    expect(String(f.mock.calls[1]?.[0])).toBe("https://e/v1/profiles/anon-1/preferences");
  });

  it("set sends setAt and clear sends the source (PF-77, PF-80)", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = client(f).withConsent(["personalization"]);
    await c.preferences.set(
      "account:1",
      { size: ["M"] },
      { actor: "import:legacy", setAt: new Date("2025-03-01T10:00:00Z") },
    );
    await c.preferences.clear("account:1", { source: "inferred,network" });
    expect(String(f.mock.calls[0]?.[0])).toContain("?actor=import%3Alegacy");
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body)).setAt).toBe("2025-03-01T10:00:00.000Z");
    expect(String(f.mock.calls[1]?.[0])).toBe(
      "https://e/v1/profiles/account%3A1/preferences?source=inferred%2Cnetwork",
    );
  });

  it("a preference change is typed by kind and a webhook change adds the deprecated names", () => {
    const ch: ProfileChange = {
      id: 7,
      subject: "account:42",
      kind: "preference_changed",
      detail: { key: "size", before: ["M"], after: ["L"], source: "stated", actor: "svc:sync" },
      at: "2026-12-19T12:00:00Z",
    };
    if (ch.kind === "preference_changed") expect(ch.detail.after).toEqual(["L"]);
    const hook: WebhookChange = { ...ch, change_id: ch.id, subject_ref: ch.subject };
    expect(hook.change_id).toBe(hook.id);
  });

  it("lookup joins include and keys", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ profiles: [] }));
    const c = client(f);
    await c.lookup(["a", "b"], { include: ["traits"], purpose: "analytics" });
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
      subjects: ["a", "b"],
      purpose: "analytics",
      include: "traits",
    });
  });

  it("profileQuery defaults the purpose", () => {
    expect(profileQuery({}).toString()).toBe("purpose=personalization");
  });
});

describe("section options and group lists through the client", () => {
  it("profile() sends the section options and refuses a bad one", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ known: false }));
    const c = client(f);
    await c.profile("a", { interests: { limit: 5, prefix: ["x/"] }, lastEvents: { limit: 2 } });
    const q = new URL(String(f.mock.calls[0]?.[0])).searchParams;
    expect(q.get("interests.limit")).toBe("5");
    expect(q.get("interests.prefix")).toBe("x/");
    expect(q.get("lastEvents.limit")).toBe("2");
    await expect(c.profile("a", { include: ["nope" as never] })).rejects.toThrow(/valid sections/);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("groups.list() calls GET /v1/groups with the filters", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ groups: [] }));
    await client(f).groups.list({ kind: ["store", "team"], member: "account:a", role: "owner" });
    const u = new URL(String(f.mock.calls[0]?.[0]));
    expect(u.pathname).toBe("/v1/groups");
    expect(u.searchParams.get("kind")).toBe("store,team");
    expect(u.searchParams.get("member")).toBe("account:a");
    expect(u.searchParams.get("role")).toBe("owner");
    await expect(client(f).groups.list({ role: "owner" })).rejects.toThrow(/role needs member/);
  });

  it("lookup() sends the section options in the body and refuses a bad one", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ profiles: [] }));
    const c = client(f);
    await c.lookup(["a"], { interests: { limit: 20 }, lastEvents: { limit: 5 } });
    const body = JSON.parse(String(f.mock.calls[0]?.[1]?.body));
    expect(body.interests).toEqual({ limit: 20 });
    expect(body.lastEvents).toEqual({ limit: 5 });
    expect(() => c.lookup(["a"], { interests: { limit: 0 } })).toThrow(/interests.limit/);
    expect(profileQuery({ interests: { limit: 3 } }).get("interests.limit")).toBe("3");
  });
});

describe("read cost and consistency (PF-9, PF-7, PF-113)", () => {
  const doc = { known: true, etag: 'W/"t1"', subject: "a" };
  const resp = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: status === 304 ? {} : { etag: 'W/"t1"' },
    });

  it("sends If-None-Match on a repeat read and returns the kept document on 304", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(resp(200, doc))
      .mockResolvedValueOnce(resp(304));
    const c = client(f);
    expect(await c.profile("a")).toEqual(doc);
    expect(await c.profile("a")).toEqual(doc);
    const h = (i: number) => new Headers(f.mock.calls[i]?.[1]?.headers as HeadersInit);
    expect(h(0).get("if-none-match")).toBeNull();
    expect(h(1).get("if-none-match")).toBe('W/"t1"');
  });

  it("fresh: true and afterEvent are never conditional, and afterEvent adds waitMs", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => resp(200, doc));
    const c = client(f);
    await c.profile("a");
    await c.profile("a", { fresh: true });
    await c.profile("a", { afterEvent: "e1", waitMs: 800 });
    const h = (i: number) => new Headers(f.mock.calls[i]?.[1]?.headers as HeadersInit);
    expect(h(1).get("if-none-match")).toBeNull();
    expect(h(2).get("if-none-match")).toBeNull();
    const q = new URL(String(f.mock.calls[2]?.[0])).searchParams;
    expect([q.get("afterEvent"), q.get("waitMs")]).toEqual(["e1", "800"]);
  });

  it("profiles() chunks 1,000 for the cheap sections, 100 otherwise, 25 with explain", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async (_u, init) => {
      const n = (JSON.parse(String(init?.body)) as { subjects: string[] }).subjects.length;
      return json({ profiles: Array.from({ length: n }, () => ({ known: false })) });
    });
    const c = client(f);
    const ids = Array.from({ length: 2300 }, (_, i) => `s${i}`);
    const sizes = () => f.mock.calls.map((x) => JSON.parse(String(x[1]?.body)).subjects.length);
    expect((await c.profiles(ids, { include: ["segments", "consent"] })).length).toBe(2300);
    expect(sizes()).toEqual([1000, 1000, 300]);
    f.mockClear();
    await c.profiles(ids.slice(0, 250), { include: ["interests"] });
    expect(sizes()).toEqual([100, 100, 50]);
    f.mockClear();
    await c.profiles(ids.slice(0, 60), { include: ["segments"], explain: true });
    expect(sizes()).toEqual([25, 25, 10]);
  });
});

describe("list preference entries (PF-73, PF-75)", () => {
  it("add and remove PATCH the preferences path; hiddenItems pages the hide list", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "sec",
      propertyId: "p1",
      remoteConfig: false,
      consent: ["personalization"],
      fetch: f,
      sleep: async () => {},
    });
    await c.preferences.add(
      "anon-1",
      "hidden_items",
      ["a", { value: "b", expiresAt: new Date("2031-01-31T00:00:00Z") }],
      { ttlDays: 30 },
    );
    await c.preferences.remove("anon-1", "hidden_items", "a");
    await c.preferences.hiddenItems("anon-1", { cursor: "c1", limit: 50 });
    expect(f.mock.calls[0]?.[1]?.method).toBe("PATCH");
    expect(String(f.mock.calls[0]?.[0])).toBe("https://e/v1/profiles/anon-1/preferences");
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
      add: { hidden_items: ["a", { value: "b", expiresAt: "2031-01-31T00:00:00.000Z" }] },
      ttlDays: 30,
    });
    expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({
      remove: { hidden_items: ["a"] },
    });
    expect(String(f.mock.calls[2]?.[0])).toBe(
      "https://e/v1/profiles/anon-1/preferences/hidden-items?cursor=c1&limit=50",
    );
  });
});
