// PF-95: bulk prediction scores. The shared cases (sdk/conformance.d/f-p45.json) and the admin calls.
import { describe, expect, it, vi } from "vitest";
import whole from "../../conformance.json";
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
