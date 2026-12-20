// PF-95: bulk prediction scores. The shared cases (sdk/conformance.d/f-p45.json) and the admin calls.
import { describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";
import { Bivrotha, BivrothaError } from "./index.js";

interface Case {
  name: string;
  call: { name: string; subjects: string[] };
  request?: { method: string; path: string; body: unknown };
  status?: number;
  response?: unknown;
  result?: unknown;
  error?: boolean | { status: number; code: string };
}
const cases = (whole as unknown as { predictionScores: { cases: Case[] } }).predictionScores.cases;

describe("shared conformance suite: predictionScores", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const seen: { method: string; path: string; body: unknown }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: String(init?.method),
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body ?? "null")),
        });
        return new Response(JSON.stringify(c.response ?? {}), { status: c.status ?? 200 });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const run = () => bv.scores(c.call.name, c.call.subjects);
      if (typeof c.error === "object") {
        const e = await run().then(
          () => null,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(BivrothaError);
        expect(e).toMatchObject(c.error);
        expect(seen).toEqual([c.request]);
        return;
      }
      if (c.error) {
        await expect(run()).rejects.toThrow();
        expect(seen).toHaveLength(0);
        return;
      }
      expect(await run()).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }

  it("refuses 101 subjects before any request", async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}"));
    const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
    await expect(
      bv.scores(
        "m",
        Array.from({ length: 101 }, (_, i) => String(i)),
      ),
    ).rejects.toThrow(RangeError);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("Admin.predictions.scores", () => {
  const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
  it("keeps the old call and adds get with history and lookup", async () => {
    const f = vi.fn<typeof fetch>(async () => ok({}));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    await a.predictions.scores({ name: "m", subject: "s" });
    await a.predictions.scores.get("m", "s", { history: true, limit: 5 });
    await a.predictions.scores.lookup("m", ["a", "b"]);
    await expect(a.predictions.scores.lookup("m", [])).rejects.toThrow(RangeError);
    expect(f.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`)).toEqual([
      "GET https://app/api/v1/predictions/scores?orgId=o1&name=m&subject=s",
      "GET https://app/api/v1/predictions/scores?orgId=o1&name=m&subject=s&history=1&limit=5",
      "POST https://app/api/v1/predictions/scores/lookup?orgId=o1",
    ]);
    expect(JSON.parse(String(f.mock.calls[2]?.[1]?.body))).toEqual({
      name: "m",
      subjects: ["a", "b"],
    });
  });
});

describe("Admin.predictions.scores.list and history (AJ-65)", () => {
  const page = (items: unknown[], next: string | null) =>
    new Response(JSON.stringify({ items, total: 2, nextCursor: next }), { status: 200 });
  it("follows nextCursor to the end and keeps the filters", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page([{ subject: "a" }], "c1"))
      .mockResolvedValueOnce(page([{ subject: "b" }], null));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    const rows: unknown[] = [];
    for await (const r of a.predictions.scores.list("m", {
      sort: "-score",
      minScore: 0.5,
      limit: 1,
    }))
      rows.push(r);
    expect(rows).toEqual([{ subject: "a" }, { subject: "b" }]);
    expect(f.mock.calls.map(([u]) => String(u))).toEqual([
      "https://app/api/v1/predictions/m/scores?orgId=o1&sort=-score&minScore=0.5&limit=1",
      "https://app/api/v1/predictions/m/scores?orgId=o1&sort=-score&minScore=0.5&limit=1&cursor=c1",
    ]);
  });
  it("reads one person's history", async () => {
    const f = vi.fn<typeof fetch>(async () => page([{ score: 0.9 }], null));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    const rows: unknown[] = [];
    for await (const r of a.predictions.scores.history("m", "u1", { limit: 5 })) rows.push(r);
    expect(rows).toEqual([{ score: 0.9 }]);
    expect(String(f.mock.calls[0]?.[0])).toBe(
      "https://app/api/v1/predictions/m/scores/history?orgId=o1&subject=u1&limit=5",
    );
  });
  it("changeSettings sends the per-model rules", async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    await a.profiles.changeSettings.set({ models: { churn: { bands: [0.3, 0.7] } } });
    expect(f.mock.calls[0]?.[1]?.method).toBe("PUT");
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toMatchObject({
      models: { churn: { bands: [0.3, 0.7] } },
    });
  });
});
