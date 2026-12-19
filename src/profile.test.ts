import { describe, expect, it, vi } from "vitest";
import { Bivrotha, type ProfileChange, profileQuery, type WebhookChange } from "./index.js";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const client = (f: typeof fetch) =>
  new Bivrotha({
    baseUrl: "https://e",
    apiKey: "sec",
    propertyId: "p1",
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

describe("list preference entries (PF-73, PF-75)", () => {
  it("add and remove PATCH the preferences path; hiddenItems pages the hide list", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = client(f);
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
