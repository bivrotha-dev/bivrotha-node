import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson, eventIdFrom, importEventId } from "./event-id.js";

// the reference: RFC 4122 version 5 over node's own SHA-1
const ref = (ns: Buffer, name: string): Buffer => {
  const h = createHash("sha1").update(ns).update(name, "utf8").digest().subarray(0, 16);
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x50;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  return h;
};
const DNS = Buffer.from("6ba7b8109dad11d180b400c04fd430c8", "hex");
const fmt = (b: Buffer) => {
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

describe("eventIdFrom (EV-18)", () => {
  it("is the UUIDv5 of the parts under the namespace's own UUIDv5", () => {
    for (const [ns, ...parts] of [
      ["orders", "shop-1", "o-1"],
      ["orders"],
      ["a", "é", "注文", "x".repeat(55)],
      ["a", "x".repeat(56)],
      ["a", "x".repeat(64)],
      ["a", "x".repeat(1000)],
    ] as [string, ...string[]][])
      expect(eventIdFrom(ns, ...parts)).toBe(fmt(ref(ref(DNS, ns), parts.join("\x1f"))));
  });
  it("is stable, versioned and varies with every part", () => {
    const id = eventIdFrom("orders", "shop-1", "o-1");
    expect(id).toBe("d72073ef-d70a-5982-b204-85f530e3f834");
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(eventIdFrom("orders", "shop-1", "o-2")).not.toBe(id);
    expect(eventIdFrom("orders", "shop-1o-1")).not.toBe(id);
    expect(eventIdFrom("order", "shop-1", "o-1")).not.toBe(id);
  });
  it("refuses an empty namespace", () => {
    expect(() => eventIdFrom("")).toThrow(TypeError);
  });
});

describe("importEventId (EV-Q2)", () => {
  const row = {
    event: "purchase",
    occurredAt: "2026-03-01T12:00:00.000Z",
    props: { b: 1, a: [1, { d: 4, c: 3 }] },
  };
  it("depends on what the row says and not on key order or Date versus string", () => {
    const id = importEventId(row);
    expect(importEventId({ ...row, props: { a: [1, { c: 3, d: 4 }], b: 1 } })).toBe(id);
    expect(importEventId({ ...row, occurredAt: new Date("2026-03-01T12:00:00Z") })).toBe(id);
    expect(importEventId({ ...row, props: { ...row.props, b: 2 } })).not.toBe(id);
    expect(importEventId({ ...row, subject: { accountId: "u" } })).not.toBe(id);
    expect(importEventId({ ...row, event: "refund" })).not.toBe(id);
  });
  it("canonicalJson sorts keys at every level and drops undefined", () => {
    expect(canonicalJson({ b: [{ z: 1, y: undefined, x: null }], a: "s" })).toBe(
      '{"a":"s","b":[{"x":null,"z":1}]}',
    );
  });
});
