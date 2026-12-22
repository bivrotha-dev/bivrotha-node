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

// The shared cases (sdk/conformance.d/pf-p49.json): one request per call, the answer returned as is.
type Case = {
  name: string;
  call: {
    op: string;
    input?: never;
    subject?: string;
    limit?: number;
    cursor?: string;
    all?: true;
  };
  request: { method: string; path: string; body?: unknown };
  response: unknown;
};
describe("shared conformance suite: fixtures (PF-123)", () => {
  for (const c of (whole as unknown as { fixtures: { cases: Case[] } }).fixtures.cases) {
    it(c.name, async () => {
      const f = vi.fn<typeof fetch>().mockImplementation(async () => json(c.response));
      const p = client(f).fixtures;
      const call = c.call;
      const got =
        call.op === "fixtures.put"
          ? await p.put(call.input as never)
          : call.op === "fixtures.get"
            ? await p.get({
                subject: call.subject,
                limit: call.limit,
                cursor: call.cursor,
              } as never)
            : await p.delete(call.all ? { all: true } : { subject: call.subject as string });
      expect(got).toEqual(c.response);
      expect(f).toHaveBeenCalledTimes(1);
      expect(String(f.mock.calls[0]?.[0])).toBe(`https://e${c.request.path}`);
      expect(f.mock.calls[0]?.[1]?.method).toBe(c.request.method);
      if (c.request.body)
        expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual(c.request.body);
    });
  }

  it("answers nothing and sends nothing when the client is disabled", async () => {
    const f = vi.fn<typeof fetch>();
    const c = new Bivrotha({
      baseUrl: "https://e",
      remoteConfig: false,
      apiKey: "sec",
      disabled: true,
      fetch: f,
    });
    expect(await c.fixtures.delete({ all: true })).toEqual({ deleted: 0 });
    expect(f).not.toHaveBeenCalled();
  });
});
