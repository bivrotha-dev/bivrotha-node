// Retract and revise (MK-68, MK-67): the shared `retract` conformance section and the checks that
// need no edge.
import { describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, BivrothaError } from "./index.js";

interface RetractCase {
  name: string;
  call: {
    op: "events.retract" | "events.retractMany";
    eventId?: string;
    ids?: string[];
    replacedBy?: string;
    reason?: string;
  };
  exchanges: {
    request: { method: string; path: string; query: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: string;
}

const client = (f: typeof fetch) =>
  new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    consent: ["analytics"],
    fetch: f,
    remoteConfig: false,
  });

describe("shared conformance suite: retract", () => {
  const cases = (whole as unknown as { retract?: { cases: RetractCase[] } }).retract?.cases ?? [];
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const bv = client(f);
      const run = () =>
        c.call.op === "events.retract"
          ? bv.events.retract(c.call.eventId ?? "", {
              ...(c.call.replacedBy ? { replacedBy: c.call.replacedBy } : {}),
              ...(c.call.reason ? { reason: c.call.reason } : {}),
            })
          : bv.events.retractMany(c.call.ids ?? [], {
              ...(c.call.reason ? { reason: c.call.reason } : {}),
            });
      if (c.error) {
        const e = await run().then(
          () => null,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(BivrothaError);
        expect(e).toMatchObject({ code: c.error });
      } else {
        expect(await run()).toEqual(c.result);
      }
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
    });
  }
});

describe("retract and revision", () => {
  it("retract needs the id of the event and sends nothing without it", async () => {
    const f = vi.fn<typeof fetch>();
    expect(() => client(f).events.retract("")).toThrow(BivrothaError);
    expect(f).not.toHaveBeenCalled();
  });

  it("retractMany sends chunks of 100 ids and joins the answers", async () => {
    const bodies: { ids: string[] }[] = [];
    const f: typeof fetch = async (_u, init) => {
      const b = JSON.parse(String(init?.body)) as { ids: string[] };
      bodies.push(b);
      return new Response(
        JSON.stringify({ results: b.ids.map((id) => ({ id, retracted: true })) }),
      );
    };
    const ids = Array.from({ length: 230 }, (_, i) => `id-${i}`);
    const out = await client(f).events.retractMany(ids);
    expect(bodies.map((b) => b.ids.length)).toEqual([100, 100, 30]);
    expect(out.results).toHaveLength(230);
  });

  it("track with a revision sends it in the envelope and refuses a bad one", async () => {
    const seen: { revision?: number }[] = [];
    const f: typeof fetch = async (_u, init) => {
      seen.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ events: [{ index: 0, status: "revised" }] }));
    };
    const bv = client(f);
    await bv.track(
      "purchase",
      {},
      { accountId: "a" },
      {
        eventId: "0192f0a0-0000-7000-8000-0000000000aa",
        revision: 3,
        wait: "processed",
      },
    );
    expect(seen[0]?.revision).toBe(3);
    for (const bad of [0, -1, 1.5, 4294967296]) {
      await expect(
        bv.track("purchase", {}, { accountId: "a" }, { revision: bad, wait: "processed" }),
      ).rejects.toBeInstanceOf(BivrothaError);
    }
  });
});
