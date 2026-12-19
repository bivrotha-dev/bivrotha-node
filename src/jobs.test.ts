import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
const job = (status: string) => ({ id: "j1", kind: "events.import", status });

it("jobs.list, get and cancel map to the jobs routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.jobs.list({ kind: "events.import", status: "running", limit: 10 });
  await a.jobs.get("j/1");
  await a.jobs.cancel("j1");
  expect(String(f.mock.calls[0]?.[0])).toBe(
    "https://app/api/v1/jobs?orgId=o1&kind=events.import&status=running&limit=10",
  );
  expect(String(f.mock.calls[1]?.[0])).toBe("https://app/api/v1/jobs/j%2F1?orgId=o1");
  expect(String(f.mock.calls[2]?.[0])).toBe("https://app/api/v1/jobs/j1/cancel?orgId=o1");
  expect(f.mock.calls[2]?.[1]?.method).toBe("POST");
});

it("jobs.wait polls until the job has ended", async () => {
  const answers = [job("queued"), job("running"), { ...job("succeeded"), result: { rows: 3 } }];
  const f = vi.fn<typeof fetch>(async () => ok(answers.shift()));
  const a = new Admin({ token: "t", fetch: f });
  const done = await a.jobs.wait("j1", { intervalMs: 1 });
  expect(done).toMatchObject({ status: "succeeded", result: { rows: 3 } });
  expect(f).toHaveBeenCalledTimes(3);
});

it("jobs.wait rejects with job_wait_timeout while the job is still running", async () => {
  const f = vi.fn<typeof fetch>(async () => ok(job("running")));
  const a = new Admin({ token: "t", fetch: f });
  await expect(a.jobs.wait("j1", { timeoutMs: 5, intervalMs: 1 })).rejects.toMatchObject({
    code: "job_wait_timeout",
    status: 0,
  });
});
