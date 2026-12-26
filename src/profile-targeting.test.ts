import { describe, expect, it, vi } from "vitest";
import { Bivrotha } from "./index";

describe("profileTargeting", () => {
  it("reads one subject's targeting input with the secret key", async () => {
    const fetch = vi.fn(async () => Response.json({ subject: "account:u 1", audiences: [] }));
    const bv = new Bivrotha({ apiKey: "bvs_fake", propertyId: "p", fetch });
    const got = await bv.profileTargeting("account:u 1");
    expect(got.audiences).toEqual([]);
    expect(String(fetch.mock.calls[0]?.[0])).toContain("/v1/profiles/account%3Au%201/targeting");
  });
});
