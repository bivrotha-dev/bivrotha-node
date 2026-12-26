// Webhook redelivery, the delivery log and the outbound addresses (OP-86, OP-87): the
// `webhookDeliveries` section of the one conformance file, on a fake management API.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { Admin } from "./admin.js";

interface Case {
  name: string;
  call: { op: string } & Record<string, unknown>;
  request: { method: string; path: string; query: Record<string, string>; body?: unknown };
  status: number;
  response: unknown;
  result: unknown;
}
const cases = (whole as unknown as { webhookDeliveries: { cases: Case[] } }).webhookDeliveries
  .cases;

describe("shared conformance suite: webhookDeliveries", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(c.response), { status: c.status });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const { op, ...a } = c.call;
      const run = (): Promise<unknown> => {
        switch (op) {
          case "webhooks.redeliver":
            return admin.webhooks.redeliver(String(a.id), String(a.deliveryId));
          case "webhooks.redeliverMany": {
            const { id, ...b } = a;
            return admin.webhooks.redeliverMany(String(id), b as never);
          }
          case "meta.outboundAddresses":
            return admin.meta.outboundAddresses();
          case "deliveryLog.stats":
            return admin.deliveryLog.stats(a as never);
          default:
            throw new Error(`unknown op ${op}`);
        }
      };
      expect(await run()).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }
});
