// Group maintenance in bulk (EV-94): the shared `groupBulk` conformance section.
import { describe, expect, it } from "vitest";
import section from "../testdata/conformance.d/ev-p43.json";
import { Bivrotha } from "./index.js";

type Call =
  | { op: "batch"; groups: Parameters<Bivrotha["setGroups"]>[0] }
  | { op: "rekey"; from: string; to: string; merge?: boolean }
  | { op: "history"; group: string; opts: Record<string, string | number> };

describe("shared conformance suite: group bulk", () => {
  for (const c of section.groupBulk.cases) {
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
        call.op === "batch"
          ? await bv.setGroups(call.groups)
          : call.op === "rekey"
            ? await bv.rekeyGroup(call.from, call.to, call.merge ? { merge: true } : {})
            : await bv.groupTraitHistory(call.group, call.opts);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});
