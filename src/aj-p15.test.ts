import { expect, it, vi } from "vitest";
import whole from "../testdata/conformance.d/aj-p15.json" with { type: "json" };
import { Admin } from "./admin";

type Case = {
  name: string;
  call: { id: string; status: string; opts?: Record<string, unknown> };
  request: { method: string; path: string; body: unknown };
};
const cases = (whole as unknown as { journeyStatus: { cases: Case[] } }).journeyStatus.cases;

for (const c of cases)
  it(`journeys.setStatus: ${c.name}`, async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    await a.journeys.setStatus(c.call.id, c.call.status, c.call.opts);
    const [u, init] = f.mock.calls[0] ?? [];
    expect(init?.method).toBe(c.request.method);
    expect(new URL(String(u)).pathname).toBe(c.request.path);
    expect(JSON.parse(String(init?.body))).toMatchObject(c.request.body as object);
  });
