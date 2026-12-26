import { expect, it, vi } from "vitest";
import whole from "../testdata/conformance.d/rc-p15.json" with { type: "json" };
import { Bivrotha } from "./index.js";

type Case = {
  name: string;
  call: { catalog: string; ids: string[]; purgeSignals?: boolean };
  request: { method: string; path: string; body: unknown };
  purged: { pairs: number; popularity: number; interactions: number } | null;
};
const cases = (whole as unknown as { catalogDeletePurge: { cases: Case[] } }).catalogDeletePurge
  .cases;

for (const c of cases)
  it(`catalog.delete: ${c.name}`, async () => {
    const f = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            catalog: c.call.catalog,
            deleted: c.call.ids.length,
            ...(c.purged ? { purged: c.purged } : {}),
          }),
          {
            status: 200,
          },
        ),
    );
    const bv = new Bivrotha({ apiKey: "k", fetch: f });
    const r = await bv.catalog.delete(c.call);
    const [u, init] = f.mock.calls[0] ?? [];
    expect(init?.method).toBe(c.request.method);
    expect(new URL(String(u)).pathname).toBe(c.request.path);
    expect(JSON.parse(String(init?.body))).toEqual(c.request.body);
    if (c.purged) expect(r.purged).toEqual(c.purged);
    else expect(r.purged).toBeUndefined();
  });

it("catalog.upsert replace with purgeSignals opens a session and sends purgeSignals on commit", async () => {
  const f = vi.fn<typeof fetch>(async (u) => {
    const p = new URL(String(u)).pathname;
    const body = p.endsWith("/replace")
      ? { replaceId: "r1" }
      : p.endsWith("/commit")
        ? { deleted: 2, purged: { pairs: 1, popularity: 1, interactions: 0 } }
        : { upserted: 1 };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  const bv = new Bivrotha({ apiKey: "k", fetch: f });
  const r = await bv.catalog.upsert([{ id: "a", title: "A" }], {
    mode: "replace",
    purgeSignals: true,
  });
  expect(r.purged).toEqual({ pairs: 1, popularity: 1, interactions: 0 });
  const commit = f.mock.calls.find(([u]) => String(u).endsWith("/replace/commit"));
  expect(JSON.parse(String(commit?.[1]?.body))).toMatchObject({
    replaceId: "r1",
    purgeSignals: true,
  });
});
