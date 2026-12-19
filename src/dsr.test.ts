import { expect, it, vi } from "vitest";
import { Admin, type SubjectExportLine } from "./admin.js";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

it("dsr.exportStream gets a link, then reads the file without the token", async () => {
  const lines = [{ type: "manifest" }, { type: "event", id: "e1" }, { type: "summary" }];
  const ndjson = `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
  const f = vi.fn<typeof fetch>(async (u) =>
    String(u).includes("/export/download")
      ? new Response(ndjson, { status: 200 })
      : json({ url: "https://app/api/v1/dsr/r1/export/download?sig=s", expiresAt: "x" }, 201),
  );
  const a = new Admin({ token: "secret", orgId: "o1", baseUrl: "https://app", fetch: f });
  const got: SubjectExportLine[] = [];
  for await (const l of a.dsr.exportStream("r1")) got.push(l);
  expect(got).toEqual(lines);
  const [, link] = f.mock.calls;
  expect(link?.[0]).toBe("https://app/api/v1/dsr/r1/export/download?sig=s");
  expect(JSON.stringify(link?.[1])).not.toContain("secret");
});

it("dsr.waitBulk polls until every subject was tried", async () => {
  const answers = [{ status: "queued" }, { status: "running" }, { status: "completed", filed: 2 }];
  const f = vi.fn<typeof fetch>(async () => json(answers.shift()));
  const a = new Admin({ token: "t", fetch: f });
  expect(await a.dsr.waitBulk("j1", { intervalMs: 1 })).toMatchObject({ status: "completed" });
  expect(f).toHaveBeenCalledTimes(3);
});

it("dsr.waitBulk rejects with job_wait_timeout while the job runs", async () => {
  const f = vi.fn<typeof fetch>(async () => json({ status: "running" }));
  const a = new Admin({ token: "t", fetch: f });
  await expect(a.dsr.waitBulk("j1", { timeoutMs: 5, intervalMs: 1 })).rejects.toMatchObject({
    code: "job_wait_timeout",
  });
});
