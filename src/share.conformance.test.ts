import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

// CS-74, CS-73: the publicLinks section of sdk/conformance.d/cs-p37.json, on a fake management API.
interface Case {
  name: string;
  call: { op: string } & Record<string, unknown>;
  request: {
    method: string;
    path: string;
    query: Record<string, string>;
    body?: unknown;
    headers?: Record<string, string>;
  };
}
const file = new URL("../testdata/conformance.d/cs-p37.json", import.meta.url);
const cases = (JSON.parse(readFileSync(file, "utf8")) as { publicLinks: { cases: Case[] } })
  .publicLinks.cases;

for (const c of cases) {
  it(c.name, async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    const { op, kind, id, approval, ...rest } = c.call;
    if (op === "shares.create")
      await a.shares.create(kind as "report" | "dashboard", String(id), {
        ...rest,
        ...(approval ? { approval: String(approval) } : {}),
      });
    else if (op === "shares.revokeAll") await a.shares.revokeAll();
    else if (op === "events.delete")
      await a.events.delete(rest, approval ? { approval: String(approval) } : {});
    else throw new Error(`unmapped op ${op}`);
    const [url, init] = f.mock.calls[0] ?? [];
    const u = new URL(String(url));
    expect(init?.method).toBe(c.request.method);
    expect(u.pathname).toBe(`/api/v1${c.request.path}`);
    expect(Object.fromEntries(u.searchParams)).toEqual(c.request.query);
    if (c.request.body !== undefined)
      expect(JSON.parse(String(init?.body))).toEqual(c.request.body);
    const h = (init?.headers ?? {}) as Record<string, string>;
    for (const [k, v] of Object.entries(c.request.headers ?? {})) expect(h[k]).toBe(v);
  });
}
