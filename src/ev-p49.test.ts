// Deleting and refunding with a server key (EV-103): the shared `corrections` conformance section and
// the checks that need no edge.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, BivrothaError } from "./index.js";

interface Case {
  name: string;
  call: {
    op: string;
    eventId?: string;
    dryRun?: boolean;
    selector?: { orderId: string } | { eventIds: string[] };
    refund?: Record<string, string>;
    query?: { eventId: string } | { orderId: string };
    id?: string;
  };
  exchanges: {
    request: { method: string; path: string; query: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result: unknown;
}

const client = (f: typeof fetch) =>
  new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });

describe("shared conformance suite: corrections", () => {
  const cases = (whole as unknown as { corrections?: { cases: Case[] } }).corrections?.cases ?? [];
  for (const c of cases) {
    it(c.name, async () => {
      const seen: {
        method?: string | undefined;
        path: string;
        query: Record<string, string>;
        body?: unknown;
      }[] = [];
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
      const b = client(f);
      const { call } = c;
      const run = {
        "events.delete": () =>
          b.events.delete(call.eventId as string, call.dryRun ? { dryRun: true } : {}),
        "events.deleteMany": () => b.events.deleteMany(call.selector as { orderId: string }),
        "refunds.create": () => b.refunds.create(call.refund as { orderId: string }),
        "refunds.list": () => b.refunds.list(call.query as { orderId: string }),
        "refunds.delete": () => b.refunds.delete(call.id as string),
      }[call.op];
      const out = await run?.();
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});

describe("corrections", () => {
  it("surfaces the edge's refusal of an ingest-only key", async () => {
    const body = JSON.stringify({ error: "insufficient_scope", message: "needs events:correct" });
    const f: typeof fetch = async () => new Response(body, { status: 403 });
    const id = "0192f0a0-0000-7000-8000-0000000000aa";
    await expect(client(f).events.delete(id)).rejects.toBeInstanceOf(BivrothaError);
  });
});
