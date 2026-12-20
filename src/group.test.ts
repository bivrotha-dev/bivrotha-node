import { describe, expect, it } from "vitest";
import { Bivrotha } from "./index";

const seen: { method: string; path: string; body: unknown }[] = [];
const bv = (status = 200, body: unknown = {}) => {
  seen.length = 0;
  const f: typeof fetch = async (u, init) => {
    seen.push({
      method: String(init?.method),
      path: new URL(String(u)).pathname,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return new Response(JSON.stringify(body), { status });
  };
  return new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
};

describe("group relationship and tokens (MK-7, MK-8)", () => {
  it("reads one subject at a group", async () => {
    await bv().groupSubject("store 9", "u1", { purpose: "analytics" });
    expect(seen[0]).toMatchObject({ method: "GET", path: "/v1/groups/store%209/subjects/u1" });
  });
  it("batches subjects and refuses 0 and 101 before sending", async () => {
    const c = bv(200, { results: [{ subject: "u1", known: true }] });
    expect(await c.groupSubjects("g", ["u1"])).toEqual([{ subject: "u1", known: true }]);
    expect(seen[0]?.body).toEqual({ subjects: ["u1"] });
    await expect(c.groupSubjects("g", [])).rejects.toThrow(RangeError);
    await expect(c.groupSubjects("g", Array(101).fill("x"))).rejects.toThrow(RangeError);
    expect(seen).toHaveLength(1);
  });
  it("writes and deletes relationship traits", async () => {
    const c = bv();
    await c.setGroupSubjectTraits("g", "u1", { tier: "gold" });
    await c.deleteGroupSubjectTraits("g", "u1");
    expect(seen.map((s) => s.method)).toEqual(["PUT", "DELETE"]);
    expect(seen[0]?.body).toEqual({ traits: { tier: "gold" } });
  });
  it("mints a token through the namespace", async () => {
    await bv().groupTokens.mint({ group: "g", scopes: ["group:read"], ttlSeconds: 120 });
    expect(seen[0]).toMatchObject({
      method: "POST",
      path: "/v1/group-tokens",
      body: { group: "g", scopes: ["group:read"], ttlSeconds: 120 },
    });
  });
  it("mints a token", async () => {
    await bv().mintGroupToken("g", ["group:relationship"], { ttlSeconds: 600 });
    expect(seen[0]).toMatchObject({
      method: "POST",
      path: "/v1/group-tokens",
      body: { group: "g", scopes: ["group:relationship"], ttlSeconds: 600 },
    });
  });
});

describe("group benchmarks (MK-15)", () => {
  it("reads the standing of one group by benchmark name", async () => {
    const c = bv(200, { groupId: "store 9", benchmarks: [{ name: "sell_through", status: "ok" }] });
    const r = await c.groups.benchmarks("store 9", { name: "sell_through", day: "2026-12-19" });
    expect(r.benchmarks[0]?.status).toBe("ok");
    expect(seen[0]).toMatchObject({ method: "GET", path: "/v1/groups/store%209/benchmarks" });
  });
});
