import { describe, expect, it } from "vitest";
import { Admin } from "./admin.js";

const ORG = "11111111-2222-4333-8444-555555555555";
const P = "0193a5e0-0000-7000-8000-000000000001";

const admin = (seen: { method: string; url: URL; body: unknown }[], answer: unknown = {}) =>
  new Admin({
    baseUrl: "https://app.test",
    token: "t",
    orgId: ORG,
    fetch: (async (u: string, init?: RequestInit) => {
      seen.push({
        method: String(init?.method ?? "GET"),
        url: new URL(String(u)),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify(answer), { status: 200 });
    }) as unknown as typeof fetch,
  } as never);

describe("admin.addresses (AJ-48)", () => {
  it("lists a person's addresses", async () => {
    const seen: { method: string; url: URL; body: unknown }[] = [];
    const items = [{ kind: "chat_handle", network: "telegram", hint: "…0142" }];
    const got = await admin(seen, { items }).addresses.listAddresses(P);
    expect(got).toEqual(items);
    expect(seen[0]?.method).toBe("GET");
    expect(seen[0]?.url.pathname).toBe(`/api/v1/profiles/${P}/addresses`);
    expect(seen[0]?.url.searchParams.get("orgId")).toBe(ORG);
  });

  it("sets a chat handle (kind defaults to chat_handle)", async () => {
    const seen: { method: string; url: URL; body: unknown }[] = [];
    await admin(seen).addresses.setAddress(P, { network: "discord", id: "4242" });
    expect(seen[0]?.method).toBe("PUT");
    expect(seen[0]?.url.pathname).toBe(`/api/v1/profiles/${P}/addresses`);
    expect(seen[0]?.body).toEqual({ kind: "chat_handle", network: "discord", id: "4242" });
  });

  it("removes the handle on one network", async () => {
    const seen: { method: string; url: URL; body: unknown }[] = [];
    await admin(seen, { deleted: 1 }).addresses.removeAddress(P, "telegram");
    expect(seen[0]?.method).toBe("DELETE");
    expect(seen[0]?.url.pathname).toBe(`/api/v1/profiles/${P}/addresses/chat_handle/telegram`);
  });
});
