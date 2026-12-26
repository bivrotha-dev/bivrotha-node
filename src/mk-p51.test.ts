import { describe, expect, it } from "vitest";
import fragment from "../testdata/conformance.d/mk-p51.json" with { type: "json" };
import { Bivrotha } from "./index.js";

type Case = {
  name: string;
  call: { body: Parameters<Bivrotha["embedTokens"]["mint"]>[0] };
  request: { method: string; path: string; body: unknown };
  response: unknown;
  result: unknown;
};

describe("embedTokens.mint (MK-83)", () => {
  for (const c of fragment.embedTokens.cases as unknown as Case[]) {
    it(c.name, async () => {
      const seen: { method: string; path: string; body: unknown }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: String(init?.method),
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body)),
        });
        return new Response(JSON.stringify(c.response));
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      expect(await bv.embedTokens.mint(c.call.body)).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }

  it("sends nothing when the SDK is disabled", async () => {
    let calls = 0;
    const f: typeof fetch = async () => {
      calls++;
      return new Response("{}");
    };
    const bv = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      fetch: f,
      remoteConfig: false,
      disabled: true,
    });
    expect(
      await bv.embedTokens.mint({ origin: "https://a.example", group: "g", slots: ["s"] }),
    ).toBeNull();
    expect(calls).toBe(0);
  });
});
