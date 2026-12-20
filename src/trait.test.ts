import { describe, expect, it, vi } from "vitest";
import { Admin } from "./admin.js";
import { Bivrotha, traitValue } from "./index.js";

describe("traitValue (PF-13)", () => {
  it("wraps the value with only the options given, dates as RFC 3339", () => {
    expect(
      traitValue("pro", { source: "observed", observedAt: new Date("2026-12-01T10:00:00Z") }),
    ).toEqual({ value: "pro", source: "observed", observedAt: "2026-12-01T10:00:00.000Z" });
    expect(traitValue(3, { confidence: 0.5 })).toEqual({ value: 3, confidence: 0.5 });
  });
  it("returns the value itself without options", () => {
    expect(traitValue("pro")).toBe("pro");
    expect(traitValue(null)).toBeNull();
  });
  it("refuses a bad source, confidence or time before anything is sent", () => {
    expect(() => traitValue(1, { source: "guessed" as never })).toThrow(RangeError);
    expect(() => traitValue(1, { confidence: 1.5 })).toThrow(RangeError);
    expect(() => traitValue(1, { observedAt: "yesterday-ish" })).toThrow(RangeError);
  });
  it("travels inside traits() as the attribute value, and null removes", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response("{}", { status: 202 }));
    const bv = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "sec",
      propertyId: "p1",
      fetch: f,
      remoteConfig: false,
      flushAt: 1,
      consent: ["analytics"],
    });
    await bv.traits(
      { accountId: "a1" },
      { plan: traitValue("pro", { source: "declared", confidence: 1 }), legacy_flag: null },
    );
    await bv.flush();
    const body = JSON.parse(String(f.mock.calls[0]?.[1]?.body)) as {
      attributes?: unknown;
      events?: { attributes: unknown }[];
    };
    const attrs = body.events?.[0]?.attributes ?? body.attributes;
    expect(attrs).toEqual({
      plan: { value: "pro", source: "declared", confidence: 1 },
      legacy_flag: null,
    });
  });
});

describe("Admin.profiles traits and panel (PF-12, PF-16)", () => {
  const admin = (f: typeof fetch) =>
    new Admin({ token: "t", orgId: "o1", baseUrl: "https://m", fetch: f });
  const ok =
    (b: unknown, status = 200) =>
    async () =>
      new Response(JSON.stringify(b), { status });

  it("removeTrait sends DELETE with subject and key", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(ok({ status: "queued" }, 202));
    expect(await admin(f).profiles.removeTrait("account:1", "store_count")).toEqual({
      status: "queued",
    });
    const [url, init] = f.mock.calls[0] ?? [];
    expect(init?.method).toBe("DELETE");
    const u = new URL(String(url));
    expect(u.pathname).toBe("/api/v1/profiles/traits");
    expect(u.searchParams.get("subject")).toBe("account:1");
    expect(u.searchParams.get("key")).toBe("store_count");
    expect(u.searchParams.get("orgId")).toBe("o1");
  });

  it("traitHistory takes key, limit and cursor; allTraitHistory follows the cursor", async () => {
    const pages = [
      { subject: "a", history: [{ id: 2 }], nextCursor: "c1" },
      { subject: "a", history: [{ id: 1 }], nextCursor: null },
    ];
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify(pages.shift())));
    const a = admin(f);
    const seen: unknown[] = [];
    for await (const c of a.profiles.allTraitHistory("a", { key: "plan" })) seen.push(c);
    expect(seen).toEqual([{ id: 2 }, { id: 1 }]);
    const second = new URL(String(f.mock.calls[1]?.[0])).searchParams;
    expect(second.get("cursor")).toBe("c1");
    expect(second.get("key")).toBe("plan");
  });

  it("panel joins include and traits; setPanelLayout PUTs the layout", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(ok({}));
    const a = admin(f);
    await a.profiles.panel("account:1", {
      include: ["computed", "groups"],
      traits: ["plan"],
      top: 3,
    });
    const q = new URL(String(f.mock.calls[0]?.[0])).searchParams;
    expect(q.get("include")).toBe("computed,groups");
    expect(q.get("traits")).toBe("plan");
    expect(q.get("top")).toBe("3");
    await a.profiles.setPanelLayout({ include: ["groups"], traits: [], top: 5 });
    expect(f.mock.calls[1]?.[1]?.method).toBe("PUT");
    expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({
      include: ["groups"],
      traits: [],
      top: 5,
      orgId: "o1",
    });
  });
});
