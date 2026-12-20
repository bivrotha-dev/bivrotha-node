import { describe, expect, it } from "vitest";
import { sendEnvelopes, type SignedEnvelope } from "./envelopes.js";
import { verifyWebhook } from "./webhook.js";

const env = (id: string): SignedEnvelope => ({
  id,
  type: "acme.form.submitted",
  occurred_at: "2026-12-19T10:00:00Z",
  person: { id: "acc_1" },
});

describe("sendEnvelopes (IN-41)", () => {
  it("signs the raw body and returns the per-item results of a batch", async () => {
    let seen: { body: string; sig: string } | undefined;
    const fetch = (async (_u: string, init: RequestInit) => {
      seen = { body: String(init.body), sig: (init.headers as Record<string, string>)["x-bivrotha-signature"] as string };
      return new Response(JSON.stringify({ accepted: 1, results: [{ id: "a", status: "accepted", events: 1 }, { id: "b", status: "ignored", events: 0 }] }), { status: 202 });
    }) as unknown as typeof globalThis.fetch;
    const r = await sendEnvelopes("https://e/v1/connectors/envelope?source=s", "whsec", [env("a"), env("b")], { fetch });
    expect(r.map((x) => x.status)).toEqual(["accepted", "ignored"]);
    expect(JSON.parse(seen?.body ?? "[]")).toHaveLength(2);
    expect(await verifyWebhook("whsec", seen?.body ?? "", seen?.sig)).toBe(true);
  });
  it("refuses an empty or oversized batch without a request", async () => {
    await expect(sendEnvelopes("u", "s", [])).rejects.toMatchObject({ code: "too_many" });
    await expect(sendEnvelopes("u", "s", Array.from({ length: 101 }, (_, i) => env(String(i))))).rejects.toMatchObject({ code: "too_many" });
  });
  it("marks a single envelope the consent lane did not keep", async () => {
    const fetch = (async () => new Response(JSON.stringify({ accepted: 0, warnings: [{ code: "opt_in_no_consent" }] }), { status: 202 })) as unknown as typeof globalThis.fetch;
    const [r] = await sendEnvelopes("u", "s", [env("a")], { fetch });
    expect(r).toMatchObject({ lane: "anonymous", reason: "opt_in_no_consent" });
  });
});
