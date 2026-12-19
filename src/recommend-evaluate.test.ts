import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const ev = (status: string) => ({ id: "e1", status, params: {}, result: null, error: null });
const admin = (f: typeof fetch) =>
  new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });

it("recommend.evaluate posts the body and the reads map to the evaluation routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ id: "e1", status: "queued" }, 202));
  const a = admin(f);
  await a.recommend.evaluate({ slot: "home", config: { rules: { boost: [] } }, days: 30, k: 10 });
  await a.recommend.evaluation("e/1");
  await a.recommend.evaluations();
  await a.recommend.strategies({ catalog: "shop" });
  expect(String(f.mock.calls[0]?.[0])).toBe("https://app/api/v1/recommend/evaluations?orgId=o1");
  expect(f.mock.calls[0]?.[1]?.method).toBe("POST");
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
    slot: "home",
    config: { rules: { boost: [] } },
    days: 30,
    k: 10,
  });
  expect(String(f.mock.calls[1]?.[0])).toBe(
    "https://app/api/v1/recommend/evaluations/e%2F1?orgId=o1",
  );
  expect(String(f.mock.calls[2]?.[0])).toBe("https://app/api/v1/recommend/evaluations?orgId=o1");
  expect(String(f.mock.calls[3]?.[0])).toBe(
    "https://app/api/v1/recommend/strategies?orgId=o1&catalog=shop",
  );
});

it("recommend.waitEvaluation polls until done or failed", async () => {
  const answers = [ev("queued"), ev("running"), ev("done")];
  const f = vi.fn<typeof fetch>(async () => ok(answers.shift()));
  const done = await admin(f).recommend.waitEvaluation("e1", { intervalMs: 1 });
  expect(done.status).toBe("done");
  expect(f).toHaveBeenCalledTimes(3);
});

it("recommend.waitEvaluation rejects with evaluation_wait_timeout while it still runs", async () => {
  const f = vi.fn<typeof fetch>(async () => ok(ev("running")));
  await expect(
    admin(f).recommend.waitEvaluation("e1", { timeoutMs: 5, intervalMs: 1 }),
  ).rejects.toMatchObject({ status: 0, code: "evaluation_wait_timeout" });
});

it("a running evaluation is a 409 the caller can read", async () => {
  const f = vi.fn<typeof fetch>(async () =>
    ok({ error: "evaluation_running", message: "busy" }, 409),
  );
  await expect(admin(f).recommend.evaluate({ slot: "home" })).rejects.toMatchObject({
    status: 409,
    code: "evaluation_running",
  });
});
