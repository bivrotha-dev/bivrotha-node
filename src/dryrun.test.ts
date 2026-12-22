// Dry run (EV-24): the shared `dryRun` conformance section, and the consent gate.
import { describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha } from "./index.js";

interface DryRunCase {
  name: string;
  call: { event: string; props: Record<string, unknown>; subject: Record<string, string> };
  exchanges: {
    request: { method: string; path: string; query: Record<string, string> };
    status: number;
    response: unknown;
  }[];
  result: unknown;
}

describe("shared conformance suite: dry run", () => {
  for (const c of (whole as unknown as { dryRun: { cases: DryRunCase[] } }).dryRun.cases) {
    it(c.name, async () => {
      const seen: { method?: string | undefined; path: string; query: Record<string, string> }[] =
        [];
      const bodies: { eventName: string; subject: Record<string, string> }[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
        remoteConfig: false,
      });
      const out = await bv.events.dryRun(c.call.event, c.call.props, c.call.subject);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(bodies[0]?.eventName).toBe(c.call.event);
      if (c.call.subject.accountId)
        expect(bodies[0]?.subject).toMatchObject({ accountId: c.call.subject.accountId });
      expect(out).toEqual(c.result);
    });
  }

  it("sends nothing without consent for the purpose", async () => {
    const f = vi.fn<typeof fetch>();
    const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
    expect(await bv.events.dryRun("page_view")).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
});
