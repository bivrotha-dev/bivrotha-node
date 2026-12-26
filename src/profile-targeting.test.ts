import { describe, expect, it, vi } from "vitest";
import { Bivrotha } from "./index.js";

describe("profileTargeting", () => {
  it("reads one subject's targeting input", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify({ audiences: [] })));
    const bv = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "sec",
      propertyId: "p1",
      remoteConfig: false,
      fetch: f,
    });
    const got = await bv.profileTargeting("account:u 1");
    expect(got.audiences).toEqual([]);
    expect(String(f.mock.calls[0]?.[0])).toContain("/v1/profiles/account%3Au%201/targeting");
  });
});
