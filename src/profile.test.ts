import { describe, expect, it, vi } from "vitest";
import { Bivrotha, profileQuery } from "./index.js";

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
