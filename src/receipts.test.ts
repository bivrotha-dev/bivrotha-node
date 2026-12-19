import { describe, expect, it, vi } from "vitest";
import { Bivrotha, type ClientOptions } from "./index.js";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const mk = (f: typeof fetch) =>
  new Bivrotha({
    baseUrl: "https://e/",
    apiKey: "k",
    consent: ["analytics"],
    fetch: f,
    remoteConfig: false,
    onError: () => {},
  } as ClientOptions);
const url = (f: { mock: { calls: unknown[][] } }, n: number) =>
  new URL(String(f.mock.calls[n]?.[0]));

describe("event receipts (EV-31, EV-34)", () => {
  it("events.list sends every filter and returns the cursor", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => json({ events: [], nextCursor: "c2", requestId: "r" }));
    const r = await mk(f).events.list({
      status: "quarantined",
      eventName: "purchase",
      reason: "schema:",
      source: "shop-web",
      from: new Date("2026-12-19T10:00:00Z"),
      to: "2026-12-19T11:00:00Z",
      cursor: "c1",
      limit: 25,
    });
    expect(r.nextCursor).toBe("c2");
    const q = url(f, 0).searchParams;
    expect(Object.fromEntries(q)).toEqual({
      status: "quarantined",
      eventName: "purchase",
      reason: "schema:",
      source: "shop-web",
      from: "2026-12-19T10:00:00.000Z",
      to: "2026-12-19T11:00:00Z",
      cursor: "c1",
      limit: "25",
    });
  });

  it("events.iterate follows nextCursor until it is null", async () => {
    const pages = [
      { events: [{ id: "a", status: "stored" }], nextCursor: "p2" },
      { events: [{ id: "b", status: "stored" }], nextCursor: "p3" },
      { events: [{ id: "c", status: "stored" }], nextCursor: null },
    ];
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json(pages.shift()));
    const seen: string[] = [];
    for await (const e of mk(f).events.iterate({ status: "stored", limit: 1 })) seen.push(e.id);
    expect(seen).toEqual(["a", "b", "c"]);
    expect(f).toHaveBeenCalledTimes(3);
    expect(url(f, 0).searchParams.get("cursor")).toBeNull();
    expect(url(f, 1).searchParams.get("cursor")).toBe("p2");
    expect(url(f, 2).searchParams.get("cursor")).toBe("p3");
    expect(url(f, 2).searchParams.get("status")).toBe("stored");
  });

  it("events.fates posts the ids and chunks past 1000", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async (_u, init) => {
      const ids = (JSON.parse(String(init?.body)) as { ids: string[] }).ids;
      return json({
        events: ids.slice(0, 1).map((id) => ({ id, status: "stored" })),
        unknown: ids.slice(1),
        clientIds: { [ids[0] ?? ""]: "sent" },
        requestId: "r",
      });
    });
    const ids = Array.from(
      { length: 1500 },
      (_, i) => `00000000-0000-7000-8000-${String(i).padStart(12, "0")}`,
    );
    const r = await mk(f).events.fates(ids);
    expect(f).toHaveBeenCalledTimes(2);
    expect(url(f, 0).pathname).toBe("/v1/events/fates");
    expect(f.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body)).ids).toHaveLength(1000);
    expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body)).ids).toHaveLength(500);
    expect(r.events).toHaveLength(2);
    expect(r.unknown).toHaveLength(1498);
    expect(Object.keys(r.clientIds)).toHaveLength(2);
  });

  it("track sends excludeFrom on the envelope and omits it when empty (MK-104)", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
    const c = mk(f);
    await c.track(
      "item_viewed",
      {},
      { accountId: "u" },
      { excludeFrom: ["popularity", "reputation"] },
    );
    await c.track("item_viewed", {}, { accountId: "u" }, { excludeFrom: [] });
    await c.flush();
    const sent = f.mock.calls.flatMap((x) => {
      const b = JSON.parse(String((x[1] as RequestInit).body));
      return Array.isArray(b) ? b : (b.events ?? [b]);
    });
    expect(sent[0].excludeFrom).toEqual(["popularity", "reputation"]);
    expect("excludeFrom" in sent[1]).toBe(false);
  });

  it("events.exclude PATCHes the id with the list (MK-104)", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        json({ id: "e1", excludeFrom: ["popularity"], changed: true, requestId: "r" }),
      );
    const r = await mk(f).events.exclude("e1", ["popularity"]);
    expect(r).toMatchObject({ id: "e1", excludeFrom: ["popularity"], changed: true });
    expect(url(f, 0).pathname).toBe("/v1/events/e1");
    const init = f.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ excludeFrom: ["popularity"] });
  });
});
