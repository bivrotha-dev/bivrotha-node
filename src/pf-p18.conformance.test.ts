// The changeKindFilter section of the one conformance file (PF-107): sdk/conformance.json, on a fake edge.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha, BivrothaError, type ProfileChange } from "./index.js";

interface Case {
  name: string;
  call: { op: "changes"; opts: Record<string, unknown> };
  exchanges: {
    request: { method: string; path: string; query: Record<string, string> };
    status: number;
    response: unknown;
  }[];
  result?: string[];
  error?: { status: number; code: string };
}

describe("shared conformance suite: change kind filter", () => {
  const cases = (whole as unknown as { changeKindFilter: { cases: Case[] } }).changeKindFilter
    .cases;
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
        });
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      if (c.error) {
        const e = await bv.changes(c.call.opts as never).then(
          () => null,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(BivrothaError);
        expect(e).toMatchObject(c.error);
      } else {
        const out = await bv.changes(c.call.opts as never);
        expect(out.changes.map((x: ProfileChange) => x.kind)).toEqual(c.result);
      }
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
    });
  }
});

describe("typed change rows (PF-107)", () => {
  it("narrows the detail on kind", () => {
    const rows: ProfileChange[] = [
      {
        id: 1,
        subject: "u1",
        at: "2026-12-19T12:00:00Z",
        kind: "state_changed",
        detail: { field: "intent", from: "research", to: "purchase_ready", since: null },
      },
      {
        id: 2,
        subject: "u1",
        at: "2026-12-19T12:00:00Z",
        kind: "computed_crossed",
        detail: {
          trait: "listings_30d",
          value: 0,
          previous: 3,
          op: "lte",
          threshold: 0,
          direction: "down",
        },
      },
    ];
    const seen = rows.map((r) =>
      r.kind === "state_changed"
        ? r.detail.to
        : r.kind === "computed_crossed"
          ? r.detail.direction
          : "",
    );
    expect(seen).toEqual(["purchase_ready", "down"]);
  });
});
