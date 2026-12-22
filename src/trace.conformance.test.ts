// The `trace` section of the one conformance file (DX-107): sdk/conformance.json.
// The public mirror copies it to testdata/conformance.json and repoints this import (overlay.py).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import { nextRequest } from "./middleware.js";
import { createTestClient } from "./testing.js";

interface Case {
  name: string;
  sdks?: string[];
  traceparent: string | null;
  requestHeader?: string;
  expect: { traceparent: string | null };
}

const cases = (whole as unknown as { trace: { cases: Case[] } }).trace.cases;

describe("trace conformance", () => {
  for (const c of cases.filter((x) => !x.sdks || x.sdks.includes("node"))) {
    it(c.name, async () => {
      const t = createTestClient();
      const opts = c.traceparent === null ? {} : { traceparent: c.traceparent };
      if (c.requestHeader !== undefined) {
        const req = new Request("https://x/a", { headers: { traceparent: c.requestHeader } });
        await nextRequest(t.client, req, { consent: () => ["analytics"] }).track(
          "e",
          {},
          { anonymousId: "u" },
          opts,
        );
      } else {
        await t.client.track("e", {}, { anonymousId: "u" }, opts);
      }
      const sent = await t.expectTracked("e");
      expect(sent.traceparent ?? null).toBe(c.expect.traceparent);
    });
  }
});
