import { expect, it, vi } from "vitest";
import whole from "../testdata/conformance.d/aj-p20.json" with { type: "json" };
import { Admin } from "./admin";

type Case = {
  name: string;
  call: { method: string; args: unknown[] };
  request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
};
const cases = (whole as unknown as { journeyHoldout: { cases: Case[] } }).journeyHoldout.cases;

for (const c of cases)
  it(`${c.call.method}: ${c.name}`, async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    const [group, name] = c.call.method.split(".") as [string, string];
    const fn = (
      a as unknown as Record<string, Record<string, (...x: unknown[]) => Promise<unknown>>>
    )[group]?.[name];
    await fn?.(...c.call.args);
    const [u, init] = f.mock.calls[0] ?? [];
    expect(init?.method).toBe(c.request.method);
    const url = new URL(String(u));
    expect(url.pathname).toBe(c.request.path);
    for (const [k, v] of Object.entries(c.request.query ?? {}))
      expect(url.searchParams.get(k)).toBe(v);
    if (c.request.body !== undefined)
      expect(JSON.parse(String(init?.body))).toMatchObject(c.request.body as object);
  });

it("holdoutStats repeats goal once per event", async () => {
  const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.journeys.holdoutStats({ goal: ["purchase", "signup"] });
  const url = new URL(String(f.mock.calls[0]?.[0]));
  expect(url.searchParams.getAll("goal")).toEqual(["purchase", "signup"]);
});
