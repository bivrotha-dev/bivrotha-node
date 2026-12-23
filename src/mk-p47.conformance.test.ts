// The catalogAvailability section of the one conformance file (MK-73, MK-76): sdk/conformance.d/mk-p47.json.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha } from "./index.js";

interface Case {
  name: string;
  call: { op: "catalog.setAvailability" | "catalog.putSignals"; catalog: string } & Record<
    string,
    unknown
  >;
  exchanges: {
    request: { method: string; path: string; body: unknown };
    status: number;
    response: unknown;
  }[];
  result: unknown;
}

describe("shared conformance suite: catalogAvailability", () => {
  const { cases } = (whole as unknown as { catalogAvailability: { cases: Case[] } })
    .catalogAvailability;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body)),
        });
        return new Response(JSON.stringify(ex?.response ?? {}), { status: ex?.status ?? 500 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        managementUrl: "https://app",
        apiKey: "k",
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      const { op, catalog, ...rest } = c.call;
      const got =
        op === "catalog.setAvailability"
          ? await bv.catalog.setAvailability(rest.items as never, { catalog })
          : await bv.catalog.putSignals(rest.signals as never, { catalog });
      expect(got).toEqual(c.result);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
    });
  }

  it("sends nothing and answers empty when disabled", async () => {
    const f = (() => {
      throw new Error("no request expected");
    }) as unknown as typeof fetch;
    const bv = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      fetch: f,
      disabled: true,
      remoteConfig: false,
    });
    expect(await bv.catalog.setAvailability([{ id: "i1", available: false }])).toEqual({
      catalog: "default",
      updated: 0,
      unknown: [],
      appliedAt: null,
    });
  });
});
