import { describe, expect, it, vi } from "vitest";
import { Bivrotha } from "./index.js";

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 202 });
const body = (f: ReturnType<typeof vi.fn<typeof fetch>>, i = 0) =>
  JSON.parse(String(f.mock.calls[i]?.[1]?.body));

describe("group and import (EV-9, EV-11)", () => {
  it("group posts a group event with group_id and traits", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f });
    expect(await c.group("store-1", { name: "Acme", plan: "pro" }, { accountId: "u1" })).toBe(true);
    expect(f.mock.calls[0]?.[0]).toBe("https://e/v1/group");
    expect(body(f)).toMatchObject({
      eventName: "group",
      subject: { accountId: "u1" },
      attributes: { group_id: "store-1", name: "Acme", plan: "pro" },
    });
  });

  it("group is fail-closed without consent", async () => {
    const f = vi.fn<typeof fetch>();
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f });
    expect(await c.group("g")).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it("importEvents keeps real ids and timestamps, chunks by 1000, sums results", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async (_u, init) => {
      const n = JSON.parse(String(init?.body)).events.length;
      return json({ accepted: n, quarantined: 0 });
    });
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f });
    const events = Array.from({ length: 1500 }, (_, i) => ({
      event: "purchase",
      occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
      props: { order_id: `o${i}`, revenue: { amount: "1.00", currency: "USD" } },
      ...(i === 0 ? { eventId: "0190f3f0-0000-7000-8000-000000000001" } : {}),
    }));
    events.push({ event: "x", occurredAt: new Date(), props: {}, purpose: "advertising" } as never);
    const r = await c.importEvents(events);
    expect(r).toEqual({ accepted: 1500, quarantined: 0, skipped: 1 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[0]?.[0]).toBe("https://e/v1/import");
    const first = body(f).events[0];
    expect(first.eventId).toBe("0190f3f0-0000-7000-8000-000000000001");
    expect(first.occurredAt).toBe("2026-01-01T00:00:00.000Z");
  });
});
