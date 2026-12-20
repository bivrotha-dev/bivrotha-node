import { describe, expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

// PF-110: the profile export as an async iterator over the cursors.
const admin = (f: typeof fetch) =>
  new Admin({ baseUrl: "https://app", token: "t", orgId: "o1", fetch: f });
const page = (profiles: unknown[], next: string | null) => async () =>
  new Response(JSON.stringify({ profiles, next, asOf: "2026-12-19T10:00:00.000Z" }), {
    status: 200,
  });

describe("profiles.exportProfiles (PF-110)", () => {
  it("follows the cursors, sends the filters on every page and keeps the asOf", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(page([{ subject: "a" }, { subject: "b" }], "c1"))
      .mockImplementationOnce(page([{ subject: "c" }], null));
    const run = admin(f).profiles.exportProfiles({
      updatedAfter: new Date("2026-12-01T00:00:00Z"),
      audience: "aud1",
      include: ["traits", "interests"],
      source: "first_party",
      class: ["A", "B"],
    });
    const seen: unknown[] = [];
    for await (const d of run) seen.push(d);
    expect(seen).toHaveLength(3);
    expect(run.count).toBe(3);
    expect(run.done).toBe(true);
    expect(run.asOf).toBe("2026-12-19T10:00:00.000Z");
    const [u1, u2] = f.mock.calls.map((c) => new URL(String(c[0])));
    expect(u1?.pathname).toBe("/api/v1/profiles/export");
    expect(Object.fromEntries(u1?.searchParams ?? [])).toMatchObject({
      updatedAfter: "2026-12-01T00:00:00.000Z",
      audience: "aud1",
      include: "traits,interests",
      source: "first_party",
      class: "A,B",
      limit: "200",
    });
    expect(u1?.searchParams.has("cursor")).toBe(false);
    expect(u2?.searchParams.get("cursor")).toBe("c1");
    expect(u2?.searchParams.get("audience")).toBe("aud1");
  });

  it("keeps the cursor when the caller stops early, so a later run can continue", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(page([{ subject: "a" }], "c9"));
    const run = admin(f).profiles.exportProfiles({ pageSize: 1 });
    for await (const _ of run) break;
    expect(run.next).toBe("c9");
    expect(run.done).toBe(false);
    expect(f).toHaveBeenCalledTimes(1);
    expect(new URL(String(f.mock.calls[0]?.[0])).searchParams.get("limit")).toBe("1");
  });

  it("refuses a page size or time it cannot send", async () => {
    const a = admin(vi.fn<typeof fetch>());
    expect(() => a.profiles.exportProfiles({ pageSize: 201 })).toThrow(RangeError);
    await expect(async () => {
      for await (const _ of a.profiles.exportProfiles({ updatedAfter: "yesterday-ish" })) break;
    }).rejects.toThrow(/updatedAfter/);
  });
});
