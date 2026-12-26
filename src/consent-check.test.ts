import { describe, expect, it } from "vitest";
import { Bivrotha } from "./index";

describe("consent check", () => {
  it("posts the subjects and checks as given", async () => {
    const seen: { path: string; body: unknown }[] = [];
    const f: typeof fetch = async (u, init) => {
      seen.push({ path: new URL(String(u)).pathname, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    };
    const bv = new Bivrotha({
      baseUrl: "https://e",
      apiKey: "k",
      fetch: f,
      remoteConfig: false,
    } as never);
    const req = { subject: "u1", checks: [{ purpose: "analytics", product: "web" }] };
    await bv.consent.check(req);
    expect(seen).toEqual([{ path: "/v1/consent/check", body: req }]);
  });
});
