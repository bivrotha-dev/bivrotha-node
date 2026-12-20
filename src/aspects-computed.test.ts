import { describe, expect, it } from "vitest";
import { Admin } from "./admin.js";

const seen: { path: string; query: Record<string, string> }[] = [];
const admin = new Admin({
  baseUrl: "https://app",
  token: "t",
  fetch: (async (u: string | URL) => {
    const url = new URL(String(u));
    seen.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
    return new Response(JSON.stringify({ items: [], count: 0, version: 1 }), { status: 200 });
  }) as typeof fetch,
});

describe("aspects: what the platform computes (PF-44, PF-Q10)", () => {
  it("list sends computed as a comma list and filled=auto", async () => {
    await admin.aspects.list({ computed: ["rule", "event"], filled: "auto" });
    expect(seen.at(-1)?.path).toBe("/api/v1/aspects");
    expect(seen.at(-1)?.query).toMatchObject({ computed: "rule,event", filled: "auto" });
  });

  it("folds reads GET /aspects/folds", async () => {
    const r = await admin.aspects.folds();
    expect(seen.at(-1)?.path).toBe("/api/v1/aspects/folds");
    expect(r.count).toBe(0);
  });
});
