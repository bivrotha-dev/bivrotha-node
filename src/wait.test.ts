import { describe, expect, it, vi } from "vitest";
import { Bivrotha } from "./index.js";

const reply = (status: number, b: unknown) => new Response(JSON.stringify(b), { status });
const client = (f: typeof fetch) =>
  new Bivrotha({
    baseUrl: "https://e",
    remoteConfig: false,
    apiKey: "k",
    consent: ["analytics"],
    fetch: f,
  });
const call = (f: ReturnType<typeof vi.fn<typeof fetch>>, i = 0) => ({
  url: String(f.mock.calls[i]?.[0]),
  body: JSON.parse(String(f.mock.calls[i]?.[1]?.body ?? "null")),
});

describe("wait for processing (EV-19)", () => {
  const settled = {
    accepted: 1,
    events: [{ index: 0, status: "accepted", id: "e1", fate: { status: "stored" } }],
    wait: { reached: true, waitedMs: 80 },
  };

  it("track sends now with ?wait=processed and resolves the fate", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => reply(200, settled));
    const r = await client(f).track("signup", {}, { accountId: "u1" }, { wait: "processed" });
    expect(r).toMatchObject({ reached: true, waitedMs: 80, fate: { status: "stored" } });
    expect(call(f).url).toBe("https://e/v1/events?wait=processed");
    expect(call(f).body).toMatchObject({ eventName: "signup", subject: { accountId: "u1" } });
    expect(f).toHaveBeenCalledTimes(1); // not queued
  });

  it("passes timeoutMs on identify, traits and group", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => reply(200, settled));
    await client(f).identify({ accountId: "u1" }, { wait: "processed", timeoutMs: 3000 });
    expect(call(f).url).toBe("https://e/v1/identify?wait=processed&timeoutMs=3000");
    await client(f).traits({ accountId: "u1" }, { plan: "pro" }, { wait: "processed" });
    expect(call(f, 1).url).toBe("https://e/v1/traits?wait=processed");
    await client(f).group("g1", {}, { accountId: "u1" }, { wait: "processed" });
    expect(call(f, 2).url).toBe("https://e/v1/group?wait=processed");
  });

  it("a wait that ran out resolves reached false with the queued fate", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () =>
      reply(202, {
        events: [{ index: 0, status: "accepted", fate: { status: "queued" } }],
        wait: { reached: false, waitedMs: 2000 },
      }),
    );
    const r = await client(f).track("signup", {}, { accountId: "u1" }, { wait: "processed" });
    expect(r).toMatchObject({ reached: false, fate: { status: "queued" } });
  });

  it("a busy edge says skipped", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () =>
      reply(202, {
        events: [{ index: 0, status: "accepted" }],
        wait: { reached: false, waitedMs: 0, skipped: "busy" },
      }),
    );
    const r = await client(f).track("signup", {}, { accountId: "u1" }, { wait: "processed" });
    expect(r).toMatchObject({ reached: false, skipped: "busy", fate: undefined });
  });

  it("is fail-closed without consent and sends nothing", async () => {
    const f = vi.fn<typeof fetch>();
    const c = new Bivrotha({ baseUrl: "https://e", remoteConfig: false, apiKey: "k", fetch: f });
    expect(await c.track("signup", {}, { accountId: "u1" }, { wait: "processed" })).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it("events.get takes waitMs", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => reply(200, { event: { id: "e1", status: "processed" } }));
    await client(f).events.get("e1", { waitMs: 500 });
    expect(call(f).url).toBe("https://e/v1/events/e1?waitMs=500");
    await client(f).events.get("e1");
    expect(call(f, 1).url).toBe("https://e/v1/events/e1");
  });
});

describe("batch defaults (EV-20)", () => {
  it("batch and importEvents send defaults once at the top of the body", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => reply(202, { accepted: 1 }));
    const c = client(f);
    const defaults = { context: { locale: "en-GB" }, consentRef: "c1" };
    await c.batch([{ event: "a", subject: { accountId: "u1" } }], { defaults });
    expect(call(f).url).toBe("https://e/v1/batch");
    expect(call(f).body.defaults).toEqual(defaults);
    await c.importEvents([{ event: "a", occurredAt: new Date(), subject: { accountId: "u1" } }], {
      defaults,
    });
    expect(call(f, 1).body.defaults).toEqual(defaults);
    await c.batch([{ event: "a", subject: { accountId: "u1" } }]);
    expect("defaults" in call(f, 2).body).toBe(false);
  });
});
