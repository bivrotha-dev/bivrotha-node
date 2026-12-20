import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

type Case = {
  name: string;
  call: {
    method: "previewRules" | "reapplyRules";
    rules?: { priority: string[]; limits?: Record<string, number> };
    opts?: Record<string, unknown>;
  };
  request: { method: string; path: string; body: unknown };
  status?: number;
  answer: unknown;
  returns?: unknown;
  throws?: string;
};
const file = fileURLToPath(new URL("../testdata/conformance.d/ev-p37.json", import.meta.url));
const section = JSON.parse(readFileSync(file, "utf8")).identityRulesPreview as { cases: Case[] };

describe("preview and re-apply of identity rules (EV-82)", () => {
  it.each(section.cases)("$name", async (c) => {
    const f = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(c.answer), { status: c.status ?? 200 }),
    );
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    const run =
      c.call.method === "previewRules"
        ? a.identity.previewRules(c.call.rules ?? { priority: [] }, c.call.opts)
        : a.identity.reapplyRules(c.call.opts);
    if (c.throws) {
      expect(await run.catch((x: unknown) => x)).toMatchObject({ code: c.throws });
    } else {
      expect(await run).toEqual(c.returns);
    }
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe(c.request.method);
    expect(new URL(url).pathname).toBe(c.request.path);
    expect(JSON.parse(String(init.body))).toEqual(c.request.body);
  });

  it("reads one job by id", async () => {
    const f = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ jobId: "j 1", status: "done", rulesVersion: 2 }), {
          status: 200,
        }),
    );
    const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
    expect((await a.identity.reapplyStatus("j 1")).status).toBe("done");
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("GET");
    expect(new URL(url).pathname).toBe("/api/v1/identity/rules/reapply/j%201");
  });
});
