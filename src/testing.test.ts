import { expect, it } from "vitest";
import { createTestClient, loadFixture, type RecordedFixture, replay } from "./testing.js";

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

const FIXTURE: RecordedFixture = {
  version: 1,
  recordedAt: "2026-12-19T10:00:00Z",
  subject: "subject_1",
  events: [
    {
      eventId: "00000000-0000-4000-8000-000000000001",
      eventName: "signup",
      occurredAt: "2000-01-01T00:00:00Z",
      subject: { accountId: "account_1" },
      attributes: { plan: "pro" },
    },
  ],
  profile: { traits: { plan: "pro" } },
  flags: [
    {
      key: "new-nav",
      enabled: true,
      default_variant: "on",
      variants: [{ key: "on", weight: 100, value: true }],
    } as never,
  ],
  segments: ["vip"],
  recommendations: [{ slot: "home", items: [{ itemId: "sku-1" }] }],
};

it("loads a recorded fixture and replays its events with their ids and times", async () => {
  const t = createTestClient<Events>();
  t.edge.load(loadFixture(FIXTURE));
  expect(await replay(t.client, FIXTURE)).toBe(1);
  const [sent] = await t.tracked("signup", { plan: "pro" });
  expect(sent).toMatchObject({
    eventId: "00000000-0000-4000-8000-000000000001",
    occurredAt: "2000-01-01T00:00:00Z",
  });
  expect(await t.client.profile("subject_1", { purpose: "personalization" })).toMatchObject({
    known: true,
    traits: { plan: "pro" },
  });
  expect(await t.client.segments.isMember("vip", "subject_1")).toEqual({ member: true });
  expect(t.edge.flags.map((f) => f.key)).toEqual(["new-nav"]);
  expect(t.edge.recommendations.home).toEqual([{ itemId: "sku-1" }]);
});

it("refuses a file that is not a recorded fixture", () => {
  expect(() => loadFixture({ events: [] } as never)).toThrow(/recorded fixture/);
});
