import { describe, expect, it, vi } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha } from "./index.js";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const client = (f: typeof fetch) =>
  new Bivrotha({
    baseUrl: "https://e",
    remoteConfig: false,
    apiKey: "sec",
    propertyId: "p1",
    fetch: f,
    sleep: async () => {},
  });

describe("wearers and event context (PF-18, PF-19, PF-20)", () => {
  it("wearers list, set and remove use the one-wearer routes", async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(async () => json({ wearers: [] }));
    const c = client(f);
    await c.wearers.list("account:u/1");
    await c.wearers.set("account:u/1", "mia", {
      label: "Mia",
      relation: "child",
      sizes: { "footwear.size_kids": ["3Y"] },
    });
    await c.wearers.remove("account:u/1", "mia");
    const call = (i: number) =>
      [String(f.mock.calls[i]?.[0]), f.mock.calls[i]?.[1]?.method] as const;
    expect(call(0)).toEqual(["https://e/v1/profiles/account%3Au%2F1/wearers", "GET"]);
    expect(call(1)).toEqual(["https://e/v1/profiles/account%3Au%2F1/wearers/mia", "PUT"]);
    expect(call(2)).toEqual(["https://e/v1/profiles/account%3Au%2F1/wearers/mia", "DELETE"]);
    expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({
      label: "Mia",
      relation: "child",
      sizes: { "footwear.size_kids": ["3Y"] },
    });
  });

  it("track carries role, forSelf, recipient and wearer in context", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response("{}", { status: 202 }));
    const c = new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "k",
      consent: ["analytics"],
      fetch: f,
    });
    await c.track(
      "item_viewed",
      { item_id: "i1" },
      { anonymousId: "a1" },
      { context: { role: "buyer", forSelf: false, recipient: "children", wearer: "mia" } },
    );
    await c.track("a", {}, { anonymousId: "a1" }, { context: { forSelf: true } });
    await c.track("b", {}, { anonymousId: "a1" }, { context: { page: { url: "https://x" } } });
    await c.flush();
    const events = f.mock.calls.flatMap((x) => {
      const b = JSON.parse(String(x[1]?.body));
      return b.events ?? [b];
    });
    expect(events[0].context).toMatchObject({
      role: "buyer",
      forSelf: false,
      recipient: "children",
      wearer: "mia",
    });
    expect(events[1].context.forSelf).toBe(true);
    expect(events[2].context.forSelf).toBeUndefined();
  });
});

// The shared cases (sdk/conformance.d/pf-p10.json): one request per call, the answer returned as is.
type WearerCase = {
  name: string;
  call: { op: string; subject: string; id?: string; wearer?: never };
  request: { method: string; path: string; body?: unknown };
  response: unknown;
};
describe("shared conformance suite: wearers", () => {
  for (const c of (whole as unknown as { wearers: { cases: WearerCase[] } }).wearers.cases) {
    it(c.name, async () => {
      const f = vi.fn<typeof fetch>().mockImplementation(async () => json(c.response));
      const w = client(f).wearers;
      const call = c.call as { op: string; subject: string; id: string; wearer: never };
      const got =
        call.op === "wearers.list"
          ? await w.list(call.subject)
          : call.op === "wearers.set"
            ? await w.set(call.subject, call.id, call.wearer)
            : await w.remove(call.subject, call.id);
      expect(got).toEqual(c.response);
      expect(f).toHaveBeenCalledTimes(1);
      expect(String(f.mock.calls[0]?.[0])).toBe(`https://e${c.request.path}`);
      expect(f.mock.calls[0]?.[1]?.method).toBe(c.request.method);
      if (c.request.body)
        expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual(c.request.body);
    });
  }
});

type ContextCase = {
  name: string;
  context: Record<string, unknown>;
  expect: { context?: Record<string, unknown>; absent?: string[] };
};
describe("shared conformance suite: eventContext", () => {
  for (const c of (whole as unknown as { eventContext: { cases: ContextCase[] } }).eventContext
    .cases) {
    it(c.name, async () => {
      const f = vi
        .fn<typeof fetch>()
        .mockImplementation(async () => new Response("{}", { status: 202 }));
      const bv = new Bivrotha({
        baseUrl: "https://e",
        remoteConfig: false,
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
      });
      await bv.track("e", {}, { anonymousId: "a1" }, { context: c.context });
      await bv.flush();
      const b = JSON.parse(String(f.mock.calls[0]?.[1]?.body));
      const ctx = (b.events ? b.events[0] : b).context;
      if (c.expect.context) expect(ctx).toMatchObject(c.expect.context);
      for (const k of c.expect.absent ?? []) expect(ctx).not.toHaveProperty(k);
    });
  }
});
