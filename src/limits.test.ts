import { describe, expect, it } from "vitest";
import { Admin } from "./admin.js";
import { BivrothaError, PlanLimitReachedError } from "./index.js";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("limits (OP-59, OP-62)", () => {
  it("a 402 plan_limit_reached is a PlanLimitReachedError with its numbers", async () => {
    const e = await BivrothaError.from(
      json(402, {
        error: "plan_limit_reached",
        message: "The Free plan allows 1 production properties; upgrade the plan to add more.",
        resource: "properties_prod",
        limit: 1,
        used: 1,
        plan: "free",
        upgradeUrl: "https://app.example.test/billing",
      }),
    );
    expect(e).toBeInstanceOf(PlanLimitReachedError);
    expect(e).toMatchObject({
      status: 402,
      code: "plan_limit_reached",
      resource: "properties_prod",
      limit: 1,
      used: 1,
      plan: "free",
      upgradeUrl: "https://app.example.test/billing",
    });
    expect(e.retryable).toBe(false);
  });

  it("a body without the numbers still raises the typed error", async () => {
    const e = await BivrothaError.from(json(402, { error: "plan_limit_reached" }));
    expect(e).toBeInstanceOf(PlanLimitReachedError);
    expect((e as PlanLimitReachedError).limit).toBeUndefined();
  });

  it("limits.get asks for the org, requestIncrease posts the org in the body", async () => {
    const seen: { method?: string; url: string; body?: unknown }[] = [];
    const f: typeof fetch = async (u, init) => {
      seen.push({
        ...(init?.method ? { method: init.method } : {}),
        url: String(u),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      return json(200, { ok: true });
    };
    const a = new Admin({ baseUrl: "https://app", token: "bvpat_t", orgId: "o1", fetch: f });
    await a.limits.get();
    await a.limits.requestIncrease({ scope: "mgmt", requested: 2000, reason: "batch job" });
    await a.limits.increaseRequests("o2");
    expect(seen[0]?.url).toBe("https://app/api/v1/limits?orgId=o1");
    expect(seen[1]).toMatchObject({
      method: "POST",
      body: { scope: "mgmt", requested: 2000, reason: "batch job", orgId: "o1" },
    });
    expect(seen[2]?.url).toBe("https://app/api/v1/limits/increase-requests?orgId=o2");
  });
});
