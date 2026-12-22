import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";
import { BivrothaError } from "./errors.js";

// MK-10, MK-61: the boundShares and boundLinkReads sections of sdk/conformance.d/mk-p8.json.
const file = JSON.parse(
  readFileSync(new URL("../testdata/conformance.d/mk-p8.json", import.meta.url), "utf8"),
) as {
  boundShares: { cases: { name: string; call: Record<string, unknown>; request: Req }[] };
  boundLinkReads: {
    cases: {
      name: string;
      request: { path: string; query: Record<string, string> };
      responses: [number, unknown][];
      expect: { body?: unknown; status?: number; sentQuery?: Record<string, string> };
    }[];
  };
};
interface Req {
  method: string;
  path: string;
  query: Record<string, string>;
  repeated?: Record<string, string[]>;
  body?: unknown;
}

const admin = (f: typeof fetch) =>
  new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });

for (const c of file.boundShares.cases)
  it(c.name, async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const a = admin(f);
    // the call's fields as the fixture names them; each case sends the ones its op takes
    const { op, kind, id, shareId, binds, o, route, q, groupMinCohort, ...rest } =
      c.call as unknown as {
        op: string;
        kind: "report" | "dashboard";
        id: string;
        shareId: string;
        binds: Parameters<Admin["shares"]["batch"]>[2];
        o: Parameters<Admin["shares"]["batch"]>[3];
        route: string;
        q: Parameters<Admin["analyticsRead"]>[1];
        groupMinCohort: number;
      } & NonNullable<Parameters<Admin["shares"]["create"]>[2]>;
    const k = kind;
    if (op === "shares.create") await a.shares.create(k, String(id), rest);
    else if (op === "shares.forTarget") await a.shares.forTarget(k, String(id));
    else if (op === "shares.revoke") await a.shares.revoke(k, String(id), shareId);
    else if (op === "shares.batch") await a.shares.batch(k, String(id), binds, o);
    else if (op === "analyticsSettings.get") await a.analyticsSettings.get();
    else if (op === "analyticsSettings.set") await a.analyticsSettings.set(Number(groupMinCohort));
    else if (op === "analyticsRead") await a.analyticsRead(String(route), q);
    else throw new Error(`unmapped op ${String(op)}`);
    const [url, init] = f.mock.calls[0] ?? [];
    const u = new URL(String(url));
    expect(init?.method).toBe(c.request.method);
    expect(u.pathname).toBe(`/api/v1${c.request.path}`);
    const { orgId, ...all } = Object.fromEntries(u.searchParams);
    expect(orgId).toBe("o1");
    // a repeated parameter is checked below with all its values, not as its first one
    const repeated = Object.keys(c.request.repeated ?? {});
    expect(
      Object.fromEntries(Object.entries(all).filter(([k2]) => !repeated.includes(k2))),
    ).toEqual(c.request.query);
    for (const [k2, v] of Object.entries(c.request.repeated ?? {}))
      expect(u.searchParams.getAll(k2)).toEqual(v);
    if (c.request.body !== undefined)
      expect(JSON.parse(String(init?.body))).toEqual(c.request.body);
  });

for (const c of file.boundLinkReads.cases)
  it(c.name, async () => {
    const f = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(c.responses[0]?.[1]), { status: c.responses[0]?.[0] ?? 200 }),
    );
    const a = admin(f);
    const read = a.request("GET", c.request.path, { query: c.request.query });
    if (c.expect.status) {
      const e = await read.catch((x: unknown) => x);
      expect(e).toBeInstanceOf(BivrothaError);
      expect((e as BivrothaError).status).toBe(c.expect.status);
    } else expect(await read).toEqual(c.expect.body);
    const u = new URL(String(f.mock.calls[0]?.[0]));
    for (const [k, v] of Object.entries(c.expect.sentQuery ?? {}))
      expect(u.searchParams.get(k)).toBe(v);
  });
