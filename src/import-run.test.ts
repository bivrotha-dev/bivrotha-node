import { describe, expect, it } from "vitest";
import { Bivrotha } from "./index.js";

// EV-97: importEvents names the run its events were stored under, and every chunk joins it.
const RUN = "0f6c1a52-3b7e-4c2d-9a41-8d5e7f90a1b2";

function client(answers: (() => Response)[]) {
  const urls: string[] = [];
  const f: typeof fetch = async (u) => {
    urls.push(String(u));
    return (answers.shift() ?? (() => new Response("{}", { status: 202 })))();
  };
  const bv = new Bivrotha({
    baseUrl: "https://e",
    apiKey: "k",
    consent: ["analytics"],
    fetch: f,
    remoteConfig: false,
    retry: { maxRetries: 0 },
    sleep: async () => {},
  });
  return { bv, urls };
}
const answer = (importId?: string) => () =>
  new Response(JSON.stringify({ accepted: 1, ...(importId ? { importId } : {}), requestId: "r" }), {
    status: 202,
  });
const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    event: "purchase",
    occurredAt: "2025-01-02T03:04:05Z",
    eventId: `e${i}`,
    subject: { accountId: `u${i}` },
  }));

describe("importEvents run id (EV-97)", () => {
  it("returns the run the first chunk opened and sends it with the next chunk", async () => {
    const { bv, urls } = client([answer(RUN), answer(RUN)]);
    const r = await bv.importEvents(rows(1001));
    expect(r.importId).toBe(RUN);
    expect(new URL(urls[0] as string).searchParams.get("importId")).toBeNull();
    expect(new URL(urls[1] as string).searchParams.get("importId")).toBe(RUN);
  });

  it("keeps the label it was given on every chunk", async () => {
    const { bv, urls } = client([answer("2023 orders"), answer("2023 orders")]);
    const r = await bv.importEvents(rows(1001), { importId: "2023 orders" });
    expect(r.importId).toBe("2023 orders");
    expect(urls.map((u) => new URL(u).searchParams.get("importId"))).toEqual([
      "2023 orders",
      "2023 orders",
    ]);
  });

  it("a dry run opens no run", async () => {
    const { bv } = client([answer(RUN)]);
    expect((await bv.importEvents(rows(1), { dryRun: true })).importId).toBeUndefined();
  });
});
