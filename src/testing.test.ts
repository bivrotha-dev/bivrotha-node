import { expect, it } from "vitest";
import { createTestClient } from "./testing.js";

type Events = { signup: { plan: string }; login: Record<string, never> };

it("records events and asserts on them", async () => {
  const t = createTestClient<Events>({
    trackingPlan: { signup: { required: ["plan"], properties: { plan: "string" } }, login: {} },
  });
  await t.client.track("signup", { plan: "pro" }, { accountId: "a" });
  await t.expectTracked("signup", { plan: "pro" });
  await t.expectNotTracked("login");
  await expect(t.expectTracked("signup", { plan: "free" })).rejects.toThrow(/sent: signup/);
});

it("serves profiles and segments", async () => {
  const t = createTestClient();
  t.edge.profiles.u = { traits: { plan: "pro" } };
  t.edge.segments.vip = ["u"];
  expect(await t.client.profile("u", { purpose: "personalization" })).toMatchObject({
    known: true,
    traits: { plan: "pro" },
  });
  expect(await t.client.segments.isMember("vip", "u")).toEqual({ member: true });
  expect(await t.client.segments.isMember("vip", "x")).toEqual({ member: false });
});

it("injected failures are retried", async () => {
  const t = createTestClient({ flushAt: 1 });
  t.edge.failNext(503);
  await t.client.track("a", {});
  await t.expectTracked("a");
  expect(t.edge.requests.filter((r) => r.path === "/v1/events")).toHaveLength(2);
});
