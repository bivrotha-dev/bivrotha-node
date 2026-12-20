// The server cases of the `requestId` section of sdk/conformance.json (DX-92).
import { expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Bivrotha } from "./index.js";
import type { ResponseInfo } from "./instrument.js";

type Case = {
  name: string;
  scope: string;
  options: { requestId?: string };
  answer: { status: number; headers: Record<string, string>; body: unknown };
  expect: {
    wire: "header";
    sent: string;
    error?: { requestId: string };
    response?: { status: number; requestId: string };
  };
};
const cases = (whole as unknown as { requestId: { cases: Case[] } }).requestId.cases.filter(
  (c) => c.scope === "server",
);

const SAFE = /^[A-Za-z0-9._:-]{8,128}$/;

for (const c of cases) {
  it(`requestId: ${c.name}`, async () => {
    const headers: Record<string, string>[] = [];
    const f: typeof fetch = async (_u, init) => {
      headers.push((init?.headers ?? {}) as Record<string, string>);
      return new Response(JSON.stringify(c.answer.body), {
        status: c.answer.status,
        headers: c.answer.headers,
      });
    };
    const errors: unknown[] = [];
    const responses: ResponseInfo[] = [];
    const fixed = c.options.requestId;
    const bv = new Bivrotha({
      baseUrl: "https://e/",
      apiKey: "bvk_k",
      propertyId: "p",
      consent: ["analytics"],
      remoteConfig: false,
      flushAt: 1,
      retry: { maxRetries: 0 },
      logger: { warn: () => {} },
      fetch: f,
      onError: (e: unknown) => errors.push(e),
      onResponse: (r: ResponseInfo) => responses.push(r),
      ...(fixed ? { requestId: () => fixed } : {}),
    } as never);
    await bv.track("a", {}, { accountId: "u" });
    await bv.flush();

    const id = headers[0]?.["x-request-id"];
    if (c.expect.sent === "generated") expect(id).toMatch(SAFE);
    else expect(id).toBe(c.expect.sent);
    if (c.expect.error)
      expect((errors[0] as { requestId?: string }).requestId).toBe(c.expect.error.requestId);
    else if (c.answer.status < 400) expect(errors).toHaveLength(0); // a refused 4xx batch reaches onError (DX-81)
    if (c.expect.response) {
      expect(responses[0]).toMatchObject(c.expect.response);
      expect(responses[0]?.durationMs).toBeGreaterThanOrEqual(0);
    }
  });
}
