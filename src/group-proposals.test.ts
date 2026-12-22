// Group proposals (EV-90): the shared `groupProposals` conformance section.
import { describe, expect, it } from "vitest";
import section from "../testdata/conformance.d/ev-p40.json";
import { Bivrotha } from "./index.js";

type Call =
  | { op: "list"; opts: Record<string, string | number> }
  | { op: "decide"; id: string; action: "accept" | "dismiss"; groupId?: string };

describe("shared conformance suite: group proposals", () => {
  for (const c of section.groupProposals.cases) {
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
          ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
        });
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const call = c.call as Call;
      const out =
        call.op === "list"
          ? await bv.listGroupProposals(call.opts as Parameters<Bivrotha["listGroupProposals"]>[0])
          : await bv.decideGroupProposal(
              call.id,
              call.action,
              call.groupId ? { groupId: call.groupId } : {},
            );
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});
