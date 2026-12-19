import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

it("connectors.backfill and backfillStatus map to the backfill route", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ jobId: "j1" }, 202));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.connectors.backfill("stripe", "prod 1", { since: "2026-01-01", types: ["invoice.paid"] });
  await a.connectors.backfillStatus("stripe", "prod 1");
  await a.connectors.backfillStatus("stripe", "prod 1", "j1");
  expect(f.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`)).toEqual([
    "POST https://app/api/v1/connectors/stripe/prod%201/backfill?orgId=o1",
    "GET https://app/api/v1/connectors/stripe/prod%201/backfill?orgId=o1",
    "GET https://app/api/v1/connectors/stripe/prod%201/backfill?orgId=o1&jobId=j1",
  ]);
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
    since: "2026-01-01",
    types: ["invoice.paid"],
  });
});
