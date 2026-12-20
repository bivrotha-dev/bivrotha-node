import { describe, expect, it, vi } from "vitest";
import {
  Bivrotha,
  BivrothaError,
  type ChangeGap,
  type ClientOptions,
  CursorExpiredError,
  type ProfileChange,
} from "./index.js";

const noSleep = async (_ms: number) => {};
type Overrides = { [K in keyof ClientOptions]?: ClientOptions[K] | undefined };
const mk = (f: typeof fetch, o: Overrides = {}) =>
  new Bivrotha({
    baseUrl: "https://e/",
    apiKey: "bvk_k",
    propertyId: "p",
    consent: ["analytics"],
    fetch: f,
    sleep: noSleep,
    remoteConfig: false,
    flushAt: 1,
    onError: () => {},
    ...o,
  } as ClientOptions);

const expired = {
  error: "cursor_expired",
  message: "changes before 2026-12-13T08:00:00Z were removed after 7 days; continue from after=40",
  resyncFrom: { after: "40", at: "2026-12-13T08:00:00Z" },
  retentionDays: 7,
};
const sse = (s: string) => new Response(s, { headers: { "content-type": "text/event-stream" } });
const change = (id: number) =>
  JSON.stringify({
    id,
    subject: "u",
    kind: "state_changed",
    detail: {},
    at: "2026-12-14T00:00:00Z",
  });

describe("change feed expiry (PF-108)", () => {
  it("changes() throws CursorExpiredError with where to continue", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(expired), { status: 410 }));
    const e = await mk(f)
      .changes({ after: "1" })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CursorExpiredError);
    expect(e).toBeInstanceOf(BivrothaError);
    const err = e as CursorExpiredError;
    expect(err.status).toBe(410);
    expect(err.code).toBe("cursor_expired");
    expect(err.resyncFrom).toEqual({ after: "40", at: "2026-12-13T08:00:00Z" });
    expect(err.retentionDays).toBe(7);
    expect(err.retryable).toBe(false);
    expect(f).toHaveBeenCalledTimes(1); // a 410 is not retried
  });

  it("an error without the new fields still has a resync cursor", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: "cursor_expired", message: "gone" }), { status: 410 }),
      );
    const e = (await mk(f)
      .changes({ after: "1" })
      .catch((x: unknown) => x)) as CursorExpiredError;
    expect(e.resyncFrom).toEqual({ after: "0", at: "" });
    expect(e.retentionDays).toBe(7);
  });

  it("changeStream() throws when the stream says the cursor expired", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValue(sse(`event: cursor_expired\ndata: ${JSON.stringify(expired)}\n\n`));
    const e = await mk(f)
      .changeStream({ after: "1" })
      .next()
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CursorExpiredError);
    expect((e as CursorExpiredError).resyncFrom.after).toBe("40");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("changeStream({onExpired: 'resync'}) yields one gap and continues from resyncFrom.after", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(sse(`event: cursor_expired\ndata: ${JSON.stringify(expired)}\n\n`))
      .mockResolvedValueOnce(sse(`id: 41\nevent: change\ndata: ${change(41)}\n\n`));
    const out: (ProfileChange | ChangeGap)[] = [];
    for await (const x of mk(f).changeStream({ after: "1", onExpired: "resync" })) {
      out.push(x);
      if (out.length === 2) break;
    }
    expect(out[0]).toEqual({ kind: "gap", from: "1", to: "40", at: "2026-12-13T08:00:00Z" });
    expect((out[1] as ProfileChange).id).toBe(41);
    expect(String(f.mock.calls[0]?.[0])).toContain("after=1");
    expect(String(f.mock.calls[1]?.[0])).toContain("after=40");
  });

  it("a gap from a stream that started with no cursor names 0", async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(sse(`event: cursor_expired\ndata: ${JSON.stringify(expired)}\n\n`));
    const first = await mk(f).changeStream({ onExpired: "resync" }).next();
    expect(first.value).toMatchObject({ kind: "gap", from: "0", to: "40" });
  });
});
