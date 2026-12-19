import { describe, expect, it, vi } from "vitest";
import { Bivrotha, eventIdFrom } from "./index.js";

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
    expect(r).toEqual({
      accepted: 1500,
      quarantined: 0,
      duplicate: 0,
      test: 0,
      rejected: 0,
      valid: 0,
      anonymous: 0,
      sampled: 0,
      overBudget: 0,
      skipped: 1,
      replayed: false,
      payloadMismatches: 0,
    });
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[0]?.[0]).toBe("https://e/v1/import");
    const first = body(f).events[0];
    expect(first.eventId).toBe("0190f3f0-0000-7000-8000-000000000001");
    expect(first.occurredAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("importEvents adds up every counter of every chunk (EV-10)", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () =>
      json({
        accepted: 1,
        quarantined: 0,
        duplicate: 2,
        test: 0,
        rejected: 1,
        valid: 0,
        anonymous: 3,
        sampled: 0,
        overBudget: 0,
        dryRun: false,
        warnings: [],
        events: [],
        requestId: "r",
      }),
    );
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f });
    const r = await c.importEvents([
      { event: "x", occurredAt: new Date(), subject: { accountId: "u" } },
    ]);
    expect(r).toMatchObject({ accepted: 1, duplicate: 2, rejected: 1, anonymous: 3, skipped: 0 });
  });
});

describe("event ids that dedupe (EV-15, EV-17, EV-18, EV-Q2)", () => {
  type Row = Parameters<Bivrotha["importEvents"]>[0][number];
  const first: Row = {
    event: "purchase",
    occurredAt: "2026-03-01T12:00:00Z",
    props: { b: 2, a: { y: 1, x: 2 } },
    subject: { accountId: "u1" },
  };
  const second: Row = { ...first, occurredAt: "2026-03-01T12:00:01Z", props: { a: 1 } };
  const rows = [first, second];
  const mk = (f: typeof fetch, o: Record<string, unknown> = {}) =>
    new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f, ...o });
  const ids = (f: ReturnType<typeof vi.fn<typeof fetch>>, i: number): string[] =>
    body(f, i).events.map((e: { eventId: string }) => e.eventId);

  it("importEvents derives the same ids for the same rows, whatever the key order", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 2 }));
    const c = mk(f);
    await c.importEvents(rows);
    await c.importEvents([{ ...first, props: { a: { x: 2, y: 1 }, b: 2 } }, second]);
    expect(ids(f, 0)).toEqual(ids(f, 1));
    expect(new Set(ids(f, 0)).size).toBe(2);
    expect(ids(f, 0)[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab]/);
  });

  it("importEvents keeps a given eventId", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const id = "0190f3f0-0000-7000-8000-000000000009";
    await mk(f).importEvents([{ ...first, eventId: id }]);
    expect(ids(f, 0)).toEqual([id]);
  });

  it("importEvents reports replayed and payloadMismatches", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        json({ accepted: 0, duplicate: 2, replayed: true, payloadMismatches: 1 }),
      )
      .mockImplementationOnce(async () => json({ accepted: 1, duplicate: 1, replayed: false }));
    const c = mk(f);
    expect(await c.importEvents(rows)).toMatchObject({
      duplicate: 2,
      replayed: true,
      payloadMismatches: 1,
    });
    expect(await c.importEvents(rows)).toMatchObject({ replayed: false, payloadMismatches: 0 });
    expect(await c.importEvents([])).toMatchObject({ replayed: false });
  });

  it("the dedupeKey send option travels in the envelope", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = mk(f, { flushAt: 1 });
    await c.track("purchase", {}, { accountId: "u" }, { dedupeKey: "order:o-1" });
    await c.track("purchase", {}, { accountId: "u" });
    await c.flush();
    expect(body(f, 0).dedupeKey).toBe("order:o-1");
    expect("dedupeKey" in body(f, 1)).toBe(false);
  });

  it("eventIdFrom is exported and deterministic", () => {
    expect(eventIdFrom("orders", "shop-1", "o-1")).toBe("d72073ef-d70a-5982-b204-85f530e3f834");
    expect(() => eventIdFrom("", "x")).toThrow(TypeError);
  });
});

describe("subject, purposes and atomic (EV-1, EV-5, EV-6)", () => {
  const mk = (f: typeof fetch, o: Record<string, unknown> = {}) =>
    new Bivrotha({ baseUrl: "https://e", apiKey: "k", consent: ["analytics"], fetch: f, ...o });

  it("sends accountId alone when only the account is known", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = mk(f, { flushAt: 1 });
    await c.track("order_completed", {}, { accountId: "u_1" });
    await c.flush();
    expect(body(f).subject).toEqual({ accountId: "u_1" });
  });

  it("never puts the event id in the subject, and warns once when there is no id", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const warn = vi.fn();
    const c = mk(f, { flushAt: 1, logger: { warn } });
    await c.track("a", {});
    await c.track("b", {});
    await c.flush();
    expect(body(f).subject).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("no anonymousId and no accountId");
  });

  it('purpose "inherit" leaves purposes out and passes the consent gate', async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, flushAt: 1 });
    expect(await c.track("x", {}, { accountId: "u" }, { purpose: "inherit" })).toBe(true);
    await c.flush();
    expect("purposes" in body(f)).toBe(false);
  });

  it("atomic is a query parameter of the explicit batch and import calls only", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ accepted: 1 }));
    const c = mk(f);
    const one = { event: "x", subject: { accountId: "u" } };
    await c.batch([one], { atomic: true });
    await c.batch([one]);
    await c.importEvents([{ ...one, occurredAt: new Date() }], { atomic: true });
    expect(f.mock.calls.map((x) => String(x[0]))).toEqual([
      "https://e/v1/batch?atomic=1",
      "https://e/v1/batch",
      "https://e/v1/import?atomic=1",
    ]);
  });
});
