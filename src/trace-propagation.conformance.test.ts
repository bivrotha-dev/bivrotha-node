// The `trace-propagation` section of the one conformance file (OP-88): sdk/conformance.json.
// The public mirror copies it to testdata/conformance.json and repoints this import (overlay.py).
import { afterEach, describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { createTestClient } from "./testing.js";

interface Case {
  name: string;
  sdks?: string[];
  activeSpan: string | null;
  traceparent: string | null;
  expect: { traceparent: string | null };
}

const cases = (whole as unknown as { "trace-propagation": { cases: Case[] } })["trace-propagation"]
  .cases;
const OTEL = Symbol.for("opentelemetry.js.api.1");

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[OTEL];
});

/** What the OpenTelemetry API registers, with an active span of this traceparent. */
const activeSpan = (tp: string) => {
  const [, traceId, spanId, flags] = tp.split("-");
  (globalThis as Record<symbol, unknown>)[OTEL] = {
    context: {
      active: () => ({
        getValue: (k: symbol) =>
          k === Symbol.for("OpenTelemetry Context Key SPAN")
            ? {
                spanContext: () => ({
                  traceId,
                  spanId,
                  traceFlags: Number.parseInt(flags ?? "00", 16),
                }),
              }
            : undefined,
      }),
    },
  };
};

describe("trace-propagation conformance", () => {
  for (const c of cases.filter((x) => !x.sdks || x.sdks.includes("node"))) {
    it(c.name, async () => {
      if (c.activeSpan) activeSpan(c.activeSpan);
      const t = createTestClient();
      const opts = c.traceparent === null ? {} : { traceparent: c.traceparent };
      await t.client.track("e", {}, { anonymousId: "u" }, opts);
      const sent = await t.expectTracked("e");
      expect(sent.traceparent ?? null).toBe(c.expect.traceparent);
    });
  }
});
