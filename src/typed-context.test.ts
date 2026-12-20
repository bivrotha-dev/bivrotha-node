import { describe, expect, it, vi } from "vitest";
import { Bivrotha } from "./index.js";

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 202 });
const sent = (f: ReturnType<typeof vi.fn<typeof fetch>>) => {
  const b = JSON.parse(String(f.mock.calls[0]?.[1]?.body));
  return b.events?.[0] ?? b;
};

describe("typed context and session id (EV-21, EV-22)", () => {
  it("passes a caller's typed context through untouched", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "k",
      consent: ["analytics"],
      fetch: f,
    });
    const context = {
      surface: "ios" as const,
      sessionId: "s1",
      app: { name: "buyer", version: "3.2.0", build: "412" },
      os: { name: "iOS", version: "19.1" },
      device: { model: "iPhone17,2", type: "mobile" as const },
      screen: { name: "Checkout" },
      campaign: { source: "newsletter", community: "discord:5550001" },
      network: { type: "wifi" as const },
    };
    await c.track("purchase", { order_id: "o1" }, { accountId: "u1" }, { context });
    await c.flush();
    expect(sent(f).context).toEqual(context);
  });

  it("sends no context at all when the caller gave none", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "k",
      consent: ["analytics"],
      fetch: f,
    });
    await c.track("purchase", { order_id: "o1" }, { accountId: "u1" });
    await c.flush();
    expect(sent(f).context).toBeUndefined();
  });
});
