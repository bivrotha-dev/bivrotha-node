import { describe, expect, it } from "vitest";
import type { SuppressionAddedEvent, SuppressionChannel } from "./index.js";

describe("suppression types (AJ-27)", () => {
  it("types the suppression_added webhook body", () => {
    const channel: SuppressionChannel = "email";
    const e: SuppressionAddedEvent = {
      type: "suppression_added",
      channel,
      key: "hashed_email:b5fc85e55755f9e0d030a10ab4429b6b2944855f9a0d60077fe832becbc41d72",
      reason: "hard_bounce",
      source: "connector:email.brevo",
      createdAt: "2026-12-19T12:04:31Z",
    };
    expect(e.key.startsWith("hashed_email:")).toBe(true);
  });
});
