import { afterEach, describe, expect, it } from "vitest";
import { express, nextRequest, requestState } from "./middleware.js";
import { createTestClient } from "./testing.js";
import { activeTraceparent, pickTraceparent, validTraceparent } from "./trace.js";

const tp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const other = "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-00";
const OTEL = Symbol.for("opentelemetry.js.api.1");

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[OTEL];
});

/** What the OpenTelemetry API registers: a context manager whose active context holds the span. */
const fakeOtel = (spanContext: object | undefined) => {
  (globalThis as Record<symbol, unknown>)[OTEL] = {
    context: {
      active: () => ({
        getValue: (k: symbol) =>
          k === Symbol.for("OpenTelemetry Context Key SPAN") && spanContext
            ? { spanContext: () => spanContext }
            : undefined,
      }),
    },
  };
};

describe("validTraceparent", () => {
  it("accepts W3C trace context and nothing else", () => {
    expect(validTraceparent(tp)).toBe(tp);
    for (const bad of [
      undefined,
      "",
      "junk",
      tp.toUpperCase(),
      `ff-${tp.slice(3)}`,
      `00-${"0".repeat(32)}-00f067aa0ba902b7-01`,
      `00-4bf92f3577b34da6a3ce929d0e0e4736-${"0".repeat(16)}-01`,
      `${tp}-x`,
      7,
    ]) {
      expect(validTraceparent(bad)).toBeUndefined();
    }
  });
});

describe("active OpenTelemetry span", () => {
  it("is read through the registered global, without the API installed", () => {
    expect(activeTraceparent()).toBeUndefined();
    fakeOtel({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      traceFlags: 1,
    });
    expect(activeTraceparent()).toBe(tp);
    fakeOtel({ traceId: "0".repeat(32), spanId: "00f067aa0ba902b7" });
    expect(activeTraceparent()).toBeUndefined();
    fakeOtel(undefined);
    expect(activeTraceparent()).toBeUndefined();
  });
  it("is the last resort of pickTraceparent", () => {
    fakeOtel({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      traceFlags: 0,
    });
    expect(pickTraceparent("junk", undefined)).toBe(tp.replace(/01$/, "00"));
    expect(pickTraceparent("junk", other)).toBe(other);
  });
});

describe("traceparent on events", () => {
  it("track(..., { traceparent }) attaches it and an invalid one is not sent", async () => {
    const t = createTestClient();
    await t.client.track("a", {}, { anonymousId: "u" }, { traceparent: tp });
    await t.client.track("b", {}, { anonymousId: "u" }, { traceparent: "junk" });
    expect((await t.expectTracked("a")).traceparent).toBe(tp);
    expect((await t.expectTracked("b")).traceparent).toBeUndefined();
  });

  it("a request's traceparent rides on its events and the option wins", async () => {
    const t = createTestClient();
    const bv = nextRequest(
      t.client,
      new Request("https://x/a", { headers: { cookie: "bv_consent=analytics", traceparent: tp } }),
    );
    await bv.track("one", {}, { anonymousId: "u" });
    await bv.track("two", {}, { anonymousId: "u" }, { traceparent: other });
    expect((await t.expectTracked("one")).traceparent).toBe(tp);
    expect((await t.expectTracked("two")).traceparent).toBe(other);
  });

  it("express and requestState read the header; a junk header is ignored", async () => {
    expect(requestState((n) => (n === "traceparent" ? ` ${tp} ` : undefined)).traceparent).toBe(tp);
    expect(requestState((n) => (n === "traceparent" ? "junk" : undefined))).not.toHaveProperty(
      "traceparent",
    );
    const t = createTestClient();
    const req: { headers: Record<string, string>; bivrotha?: unknown } = {
      headers: { cookie: "bv_consent=analytics", traceparent: tp },
    };
    express(t.client)(req, {}, () => {});
    await (req.bivrotha as typeof t.client).track("x", {}, { anonymousId: "u" });
    expect((await t.expectTracked("x")).traceparent).toBe(tp);
  });

  it("falls back to the active OpenTelemetry span when no header was found", async () => {
    fakeOtel({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      traceFlags: 1,
    });
    const t = createTestClient();
    await t.client.track("a", {}, { anonymousId: "u" });
    expect((await t.expectTracked("a")).traceparent).toBe(tp);
  });
});
