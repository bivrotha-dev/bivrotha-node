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
