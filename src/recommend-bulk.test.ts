import { expect, it, vi } from "vitest";
import { Admin } from "./admin.js";

const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const run = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "r1",
  status,
  total: 3,
  done: 0,
  skipped: 0,
  error: null,
  resultUrl: null,
  ...extra,
});
const admin = (f: typeof fetch) =>
  new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });

it("recommend.bulk maps to the bulk routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok(run("queued"), 202));
  const a = admin(f);
  await a.recommend.bulk.create({
    request: { slot: "digest", limit: 5 },
    subjects: ["a1"],
    skipNonPersonal: true,
  });
  await a.recommend.bulk.get("r/1");
  await a.recommend.bulk.list({ limit: 5 });
  await a.recommend.bulk.cancel("r1");
  const [post, get, list, del] = f.mock.calls;
  expect(String(post?.[0])).toBe("https://app/api/v1/recommend/bulk?orgId=o1");
  expect(post?.[1]?.method).toBe("POST");
  expect(JSON.parse(String(post?.[1]?.body))).toEqual({
    request: { slot: "digest", limit: 5 },
    subjects: ["a1"],
    skipNonPersonal: true,
  });
  expect(String(get?.[0])).toBe("https://app/api/v1/recommend/bulk/r%2F1?orgId=o1");
  expect(String(list?.[0])).toBe("https://app/api/v1/recommend/bulk?orgId=o1&limit=5");
  expect(del?.[1]?.method).toBe("DELETE");
});

it("recommend.bulk.wait polls until the run has ended", async () => {
  const answers = [run("queued"), run("running"), run("done")];
  const f = vi.fn<typeof fetch>(async () => ok(answers.shift()));
  expect((await admin(f).recommend.bulk.wait("r1", { intervalMs: 1 })).status).toBe("done");
  expect(f).toHaveBeenCalledTimes(3);
});

it("recommend.bulk.wait rejects with bulk_wait_timeout while it still runs", async () => {
  const f = vi.fn<typeof fetch>(async () => ok(run("running")));
  await expect(
    admin(f).recommend.bulk.wait("r1", { timeoutMs: 5, intervalMs: 1 }),
  ).rejects.toMatchObject({
    status: 0,
    code: "bulk_wait_timeout",
  });
});

it("recommend.bulk.download reads the NDJSON of the result link without the token", async () => {
  const rows = [
    {
      subject: "a1",
      recId: "x",
      strategy: "popular",
      items: [],
      personalized: true,
      fallback: null,
    },
    {
      subject: "a2",
      recId: "y",
      strategy: "popular",
      items: [],
      personalized: false,
      fallback: "no_history",
    },
  ];
  const f = vi.fn<typeof fetch>(async (u) =>
    String(u).includes("/results")
      ? new Response(`${rows.map((r) => JSON.stringify(r)).join("\n")}\n`)
      : ok(
          run("done", {
            resultUrl: "https://app/api/v1/recommend/bulk/r1/results?org=o1&exp=1&sig=s",
          }),
        ),
  );
  expect(await admin(f).recommend.bulk.download("r1")).toEqual(rows);
  expect(new Headers(f.mock.calls[1]?.[1]?.headers).get("authorization")).toBeNull();
});

it("recommend.bulk.download rejects bulk_not_done while there is no link", async () => {
  const f = vi.fn<typeof fetch>(async () => ok(run("running")));
  await expect(admin(f).recommend.bulk.download("r1")).rejects.toMatchObject({
    code: "bulk_not_done",
  });
});
