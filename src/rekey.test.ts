import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { Admin } from "./admin.js";
import { AliasConflictError } from "./errors.js";

type Case = {
  name: string;
  call: { method: string; from: string; to: string; opts?: Record<string, unknown> };
  request: { method: string; path: string; body: unknown };
  status?: number;
  answer: unknown;
  returns?: unknown;
  throws?: string;
};
const file = fileURLToPath(new URL("../testdata/conformance.d/ev-p36.json", import.meta.url));
const section = JSON.parse(readFileSync(file, "utf8")).accountRekey as { cases: Case[] };

describe("account id change (EV-81)", () => {
  it.each(section.cases)("$name", async (c) => {
    const f = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(c.answer), { status: c.status ?? 200 }),
    );
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    const run = a.identity.rekey(c.call.from, c.call.to, c.call.opts);
    if (c.throws) {
      const e = await run.catch((x: unknown) => x);
      expect(e).toMatchObject({ code: c.throws });
      if (c.throws === "target_exists") expect(e).toBeInstanceOf(AliasConflictError);
    } else {
      expect(await run).toEqual(c.returns);
    }
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe(c.request.method);
    expect(new URL(url).pathname).toBe(c.request.path);
    expect(JSON.parse(String(init.body))).toEqual(c.request.body);
  });

  it("rekeyMany sends the pairs with the flags", async () => {
    const f = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    await a.identity.rekeyMany([{ from: "account:A", to: "account:B" }], { merge: true });
    expect(JSON.parse(String((f.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({
      pairs: [{ from: "account:A", to: "account:B" }],
      merge: true,
    });
  });
});
