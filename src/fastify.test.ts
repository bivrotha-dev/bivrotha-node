import Fastify from "fastify";
import { describe, expect, expectTypeOf, it } from "vitest";
import bivrothaFastify, { bivrothaFastify as named } from "./fastify.js";
import type { RequestClient } from "./index.js";
import { createTestClient } from "./testing.js";

// The same file runs against fastify@4 and fastify@5 in the mirror's CI matrix.
describe("@bivrotha/node/fastify", () => {
  it("is the default and the named export", () => {
    expect(bivrothaFastify).toBe(named);
  });

  it("types request.bivrotha and sends the event with the cookie's consent", async () => {
    const t = createTestClient();
    const app = Fastify();
    await app.register(bivrothaFastify(t.client));
    app.get("/", async (request) => {
      expectTypeOf(request.bivrotha).toEqualTypeOf<RequestClient>();
      await request.bivrotha.track("page_viewed", {});
      return { ok: true };
    });
    const res = await app.inject({
      method: "GET",
      url: "/",
      headers: { cookie: "bvr_consent=analytics; bvr_aid=anon_1", "user-agent": "test-ua" },
    });
    expect(res.statusCode).toBe(200);
    const sent = await t.expectTracked("page_viewed");
    expect(sent.subject).toMatchObject({ propertyIdScoped: "anon_1" });
    await app.close();
  });

  it("still reads the old bv_consent cookie", async () => {
    const t = createTestClient();
    const app = Fastify();
    await app.register(bivrothaFastify(t.client));
    app.get("/", async (request) => ({ sent: await request.bivrotha.track("a", {}) }));
    const res = await app.inject({
      method: "GET",
      url: "/",
      headers: { cookie: "bv_consent=analytics" },
    });
    expect(res.json()).toEqual({ sent: true });
    await app.close();
  });

  it("sends nothing without consent", async () => {
    const t = createTestClient();
    const app = Fastify();
    await app.register(bivrothaFastify(t.client));
    app.get("/", async (request) => ({ sent: await request.bivrotha.track("a", {}) }));
    const res = await app.inject({ method: "GET", url: "/" });
    expect(res.json()).toEqual({ sent: false });
    await app.close();
    expect(t.edge.events).toHaveLength(0);
  });

  it("takes the account id from the session through MiddlewareOptions.accountId", async () => {
    const t = createTestClient();
    const app = Fastify();
    await app.register(bivrothaFastify(t.client, { accountId: (h) => h("x-session-account") }));
    app.get("/", async (request) => {
      await request.bivrotha.track("a", {});
      return {};
    });
    await app.inject({
      method: "GET",
      url: "/",
      headers: { cookie: "bvr_consent=analytics", "x-session-account": "acct_9" },
    });
    expect((await t.expectTracked("a")).subject).toMatchObject({ accountId: "acct_9" });
    await app.close();
  });

  it("flushes when the app closes", async () => {
    const t = createTestClient();
    const app = Fastify();
    await app.register(bivrothaFastify(t.client));
    app.get("/", async (request) => {
      await request.bivrotha.track("page_viewed", {});
      return {};
    });
    await app.inject({ method: "GET", url: "/", headers: { cookie: "bvr_consent=analytics" } });
    expect(t.edge.events).toHaveLength(0); // queued, flushAt is 20
    await app.close();
    expect(t.edge.events.map((e) => e.eventName)).toEqual(["page_viewed"]);
  });
});
