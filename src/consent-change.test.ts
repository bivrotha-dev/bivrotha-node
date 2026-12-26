import { describe, expect, it } from "vitest";
import cases from "../testdata/conformance.d/f-p42.json";
import { Bivrotha, BivrothaError } from "./index";

// CS-34 conformance cases (sdk/conformance.d/f-p42.json), run against a fake edge.
for (const c of cases.consentChange.cases) {
  describe("consent change", () => {
    it(c.name, async () => {
      const seen: { method: string; path: string }[] = [];
      const queue = [...c.responses];
      const f: typeof fetch = async (u, init) => {
        seen.push({ method: String(init?.method), path: new URL(String(u)).pathname });
        const r = queue.shift() ?? { status: 200, body: {} };
        return new Response(JSON.stringify(r.body), { status: r.status });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      const run =
        c.call.op === "consent.waitForChange"
          ? bv.consent.waitForChange(c.call.changeId, { intervalMs: 1 })
          : bv.consent.change(c.call.changeId);
      if ("error" in c) {
        const e = await run.then(
          () => null,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(BivrothaError);
        expect(e).toMatchObject(c.error as object);
      } else {
        expect(await run).toMatchObject(c.result);
      }
      expect(seen).toHaveLength(c.requests);
      expect(seen[0]).toEqual(c.request);
    });
  });
}
