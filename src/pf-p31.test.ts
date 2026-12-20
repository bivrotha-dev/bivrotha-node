import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(b), { status });

it("aspects.suggest posts the fields and aspects.setMapping / mappings / deleteMapping call /aspects/mappings (PF-52)", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ items: [] }));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });

  await a.aspects.suggest({
    fields: [{ name: "shipMode", sampleValues: ["self", "dropship"] }],
    limit: 2,
  });
  let call = f.mock.calls[0] as [string, RequestInit];
  expect(String(call[0])).toBe("https://app/api/v1/aspects/suggest?orgId=o1");
  expect(call[1].method).toBe("POST");
  expect(JSON.parse(String(call[1].body))).toEqual({
    fields: [{ name: "shipMode", sampleValues: ["self", "dropship"] }],
    limit: 2,
  });

  const mapping = {
    event: "listing_created",
    sourcePath: "/shipMode",
    aspect: "marketplace_seller.fulfilment_method",
    valueMap: { self: "self_ship" },
  };
  await a.aspects.setMapping(mapping);
  call = f.mock.calls[1] as [string, RequestInit];
  expect(call[1].method).toBe("PUT");
  expect(String(call[0])).toBe("https://app/api/v1/aspects/mappings?orgId=o1");
  expect(JSON.parse(String(call[1].body))).toEqual(mapping);

  await a.aspects.mappings({ event: "*", limit: 5 });
  const q = new URL(String((f.mock.calls[2] as [string])[0])).searchParams;
  expect([q.get("event"), q.get("limit")]).toEqual(["*", "5"]);

  f.mockImplementationOnce(async () => ok(null, 204));
  await a.aspects.deleteMapping({
    event: "*",
    sourcePath: "/shipMode",
    aspect: "marketplace_seller.fulfilment_method",
  });
  call = f.mock.calls[3] as [string, RequestInit];
  expect(call[1].method).toBe("DELETE");
  expect(Object.fromEntries(new URL(String(call[0])).searchParams)).toEqual({
    orgId: "o1",
    event: "*",
    sourcePath: "/shipMode",
    aspect: "marketplace_seller.fulfilment_method",
  });
});
