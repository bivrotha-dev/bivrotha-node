// Correct an event in place (EV-101): the shared `replace` conformance section, track's replace
// option and the checks that need no edge.
import { describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, BivrothaError } from "./index.js";

interface ReplaceCase {
  name: string;
  call: {
    eventId: string;
    event: string;
    props: Record<string, unknown>;
    subject: Record<string, string>;
  };
  exchanges: {
    request: { method: string; path: string; query: Record<string, string> };
    status: number;
    response: unknown;
  }[];
  result: unknown;
}

const client = (f: typeof fetch) =>
  new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    consent: ["analytics"],
    fetch: f,
    remoteConfig: false,
  });

describe("shared conformance suite: replace", () => {
  const cases = (whole as unknown as { replace?: { cases: ReplaceCase[] } }).replace?.cases ?? [];
  for (const c of cases) {
    it(c.name, async () => {
      const seen: { method?: string | undefined; path: string; query: Record<string, string> }[] =
        [];
      const bodies: { eventId: string; eventName: string; subject: Record<string, string> }[] = [];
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
      const out = await client(f).events.replace(
        c.call.eventId,
        c.call.event,
        c.call.props,
        c.call.subject,
      );
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(bodies[0]?.eventId).toBe(c.call.eventId);
      expect(bodies[0]?.eventName).toBe(c.call.event);
      expect(out).toEqual(c.result);
    });
  }
});

describe("replace", () => {
  it("needs the id of the stored event", async () => {
    const f = vi.fn<typeof fetch>();
    await expect(client(f).events.replace("", "purchase")).rejects.toBeInstanceOf(BivrothaError);
    expect(f).not.toHaveBeenCalled();
  });

  it("track with replace sends at once instead of queueing", async () => {
    const f = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ events: [{ index: 0, status: "replaced" }] })),
    );
    const ok = await client(f).track(
      "purchase",
      {},
      { accountId: "a" },
      {
        replace: true,
        eventId: "0192f0a0-0000-7000-8000-0000000000aa",
      },
    );
    expect(ok).toBe(true);
    expect(String(f.mock.calls[0]?.[0])).toContain("/v1/events?replace=1");
  });

  it("sends nothing without consent for the purpose", async () => {
    const f = vi.fn<typeof fetch>();
    const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
    expect(await bv.events.replace("0192f0a0-0000-7000-8000-0000000000aa", "purchase")).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
});
