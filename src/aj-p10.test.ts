import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json";
import type { SuppressionAddedEvent, SuppressionChannel } from "./index.js";

interface Case {
  name: string;
  body: SuppressionAddedEvent;
  expect: { channel: SuppressionChannel; keyKind: string; reason: string; feed: string };
}

const { cases } = (whole as unknown as { suppressionAdded: { cases: Case[] } }).suppressionAdded;

describe("suppression types (AJ-27)", () => {
  it("types the suppression_added webhook body", () => {
    const channel: SuppressionChannel = "email";
    const e: SuppressionAddedEvent = {
      type: "suppression_added",
      channel,
      key: "hashed_email:b5fc85e55755f9e0d030a10ab4429b6b2944855f9a0d60077fe832becbc41d72",
      reason: "hard_bounce",
      source: "connector:email.example",
      createdAt: "2026-12-19T12:04:31Z",
    };
    expect(e.key.startsWith("hashed_email:")).toBe(true);
  });

  it.each(cases.map((c) => [c.name, c] as const))("conformance: %s", (_n, c) => {
    const { body, expect: want } = c;
    expect(body.type).toBe("suppression_added");
    expect(body.channel).toBe(want.channel);
    expect(body.key.split(":")[0]).toBe(want.keyKind);
    expect(body.key).not.toContain("@");
    expect(body.reason).toBe(want.reason);
    expect(body.source.startsWith("connector:") ? "connector" : body.source).toBe(want.feed);
  });
});
