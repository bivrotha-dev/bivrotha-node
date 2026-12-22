import { describe, expect, it } from "vitest";
import { expressContext, fromContext, withSubject } from "./context.js";
import { createTestClient } from "./testing.js";

const deep = async () => {
  await new Promise((r) => setTimeout(r, 1));
  await fromContext()?.track("seen", {});
};

describe("request context", () => {
  it("is undefined outside a request", () => {
    expect(fromContext()).toBeUndefined();
  });
  it("tracks for the bound subject across awaits, and keeps requests apart", async () => {
    const t = createTestClient();
    await Promise.all([
      withSubject(t.client, { subject: { anonymousId: "a1" } }, deep),
      withSubject(t.client, { subject: { anonymousId: "a2" } }, deep),
    ]);
    await t.client.flush();
    expect(t.edge.events.map((e) => e.eventName)).toEqual(["seen", "seen"]);
    const all = JSON.stringify(t.edge.events);
    expect(all).toContain("a1");
    expect(all).toContain("a2");
  });
  it("expressContext reads the consent and anonymous id cookies", async () => {
    const t = createTestClient({ consent: [] });
    const mw = expressContext(t.client);
    await new Promise<void>((done) =>
      mw({ headers: { cookie: "bvr_aid=z9; bvr_consent=analytics" } }, {}, () => {
        void deep().then(done);
      }),
    );
    const hit = await t.expectTracked("seen");
    expect(JSON.stringify(hit)).toContain("z9");
  });
});
