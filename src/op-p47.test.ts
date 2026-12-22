import { expect, it, vi } from "vitest";
import whole from "../testdata/conformance.d/op-p47.json" with { type: "json" };
import { Admin } from "./admin";

type Case = {
  name: string;
  call: { method: "list" | "delete"; args: unknown[] };
  request: { method: string; path: string; query: Record<string, string> };
};
const cases = (whole as unknown as { sandboxes: { cases: Case[] } }).sandboxes.cases;

for (const c of cases)
  it(`sandboxes.${c.call.method}: ${c.name}`, async () => {
    const f = vi.fn<typeof fetch>(
      async () => new Response(c.call.method === "list" ? "[]" : "{}", { status: 200 }),
    );
    const a = new Admin({ token: "t", fetch: f, baseUrl: "https://app" });
    await (a.sandboxes[c.call.method] as (...x: unknown[]) => Promise<unknown>)(...c.call.args);
    const [u, init] = f.mock.calls[0] ?? [];
    const url = new URL(String(u));
    expect(init?.method).toBe(c.request.method);
    expect(url.pathname).toBe(c.request.path);
    for (const [k, v] of Object.entries(c.request.query)) expect(url.searchParams.get(k)).toBe(v);
  });
