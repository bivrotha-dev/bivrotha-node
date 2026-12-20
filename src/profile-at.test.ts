import { describe, expect, it, vi } from "vitest";
import { Admin, profileAtParam } from "./admin.js";

// PF-14: a profile as it was at a past time, through the management client.
const ok = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });
const admin = (f: typeof fetch) =>
  new Admin({ baseUrl: "https://app", token: "t", orgId: "o1", fetch: f });

describe("profiles.at (PF-14)", () => {
  it("reads GET /profiles with the time as RFC 3339", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(ok({ known: true }));
    await admin(f).profiles.at("account:900", new Date("2026-12-01T10:00:00Z"), {
      include: ["traits", "segments"],
      keys: ["trait.plan"],
    });
    const u = new URL(String(f.mock.calls[0]?.[0]));
    expect(u.pathname).toBe("/api/v1/profiles");
    expect(u.searchParams.get("subject")).toBe("account:900");
    expect(u.searchParams.get("at")).toBe("2026-12-01T10:00:00.000Z");
    expect(u.searchParams.get("include")).toBe("traits,segments");
    expect(u.searchParams.get("keys")).toBe("trait.plan");
    expect(f.mock.calls[0]?.[1]?.method).toBe("GET");
  });

  it("lookupAt sends one time for every subject in the body", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(ok({ profiles: [] }));
    await admin(f).profiles.lookupAt(["a", "b"], "2026-12-01T10:00:00+02:00", {
      purpose: "analytics",
    });
    const [url, init] = f.mock.calls[0] ?? [];
    expect(new URL(String(url)).pathname).toBe("/api/v1/profiles/lookup");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      subjects: ["a", "b"],
      at: "2026-12-01T08:00:00.000Z",
      purpose: "analytics",
    });
  });

  it("refuses a time that is not one before anything is sent", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(ok({}));
    expect(() => admin(f).profiles.at("a", "yesterday-ish")).toThrow(RangeError);
    expect(() => profileAtParam(new Date(Number.NaN))).toThrow(RangeError);
    expect(f).not.toHaveBeenCalled();
  });
});
