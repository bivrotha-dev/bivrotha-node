// First-party handoff (MK-80): handoff.issue(subject, audienceProperty, ttlSeconds).
import { describe, expect, it } from "vitest";
import { Bivrotha } from "./index.js";

function client(status: number, body: unknown, disabled = false) {
  const seen: { path: string; method?: string; body: Record<string, unknown> }[] = [];
  const f: typeof fetch = async (u, init) => {
    seen.push({
      path: new URL(String(u)).pathname,
      ...(init?.method ? { method: init.method } : {}),
      body: JSON.parse(String(init?.body ?? "{}")),
    });
    return new Response(JSON.stringify(body), { status });
  };
  const bv = new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    consent: ["analytics"],
    fetch: f,
    remoteConfig: false,
    ...(disabled ? { disabled: true } : {}),
  });
  return { bv, seen };
}

describe("handoff.issue", () => {
  it("asks for a first_party token for the audience property", async () => {
    const { bv, seen } = client(200, { token: "t1", expires_at: "2026-12-19T10:00:00Z" });
    expect(await bv.handoff.issue("anon_a", "prop-b", 86400)).toEqual({
      token: "t1",
      expiresAt: "2026-12-19T10:00:00Z",
    });
    expect(seen[0]).toMatchObject({ path: "/v1/handoff/issue", method: "POST" });
    expect(seen[0]?.body).toEqual({
      kind: "first_party",
      subject: "anon_a",
      audienceProperty: "prop-b",
      ttlSeconds: 86400,
    });
  });

  it("leaves ttlSeconds out by default", async () => {
    const { bv, seen } = client(200, { token: "t", expires_at: "x" });
    await bv.handoff.issue("anon_a", "prop-b");
    expect(seen[0]?.body).not.toHaveProperty("ttlSeconds");
  });

  it("rejects when the audience is another organisation", async () => {
    const { bv } = client(403, { error: "not_same_org", message: "no" });
    await expect(bv.handoff.issue("anon_a", "other")).rejects.toMatchObject({ status: 403 });
  });

  it("resolves null when the SDK is disabled", async () => {
    const { bv, seen } = client(200, {}, true);
    expect(await bv.handoff.issue("a", "b")).toBeNull();
    expect(seen).toHaveLength(0);
  });
});
