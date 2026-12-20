/**
 * Durable queue on disk: `import { fileQueueStore } from "@bivrotha/node/queue-file"`.
 * A separate subpath so Workers and Deno bundles that import `@bivrotha/node` never see node:fs.
 * One envelope per line in `<dir>/bivrotha-outbox.jsonl`, the file name and format the Go SDK uses.
 * One process per directory: two clients draining the same file would replay events twice
 * (the edge de-duplicates by eventId, so that is wasted work, not wrong data).
 */
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Envelope, QueueStore } from "./index.js";

/** @since unreleased */
export interface FileQueueOptions {
  /**
   * Directory for the outbox; created when missing.
   * @since unreleased
   */
  dir: string;
  /**
   * Refuse a push that would take the outbox past this size. Default 50 MB.
   * @since unreleased
   */
  maxBytes?: number;
}

const OUTBOX = "bivrotha-outbox.jsonl";

const sizeOf = (p: string): Promise<number> =>
  stat(p).then(
    (s) => s.size,
    () => 0,
  );

/** @since unreleased */
export function fileQueueStore({ dir, maxBytes = 50 * 1024 * 1024 }: FileQueueOptions): QueueStore {
  const outbox = join(dir, OUTBOX);
  const draining = `${outbox}.draining`;
  /** Lines of a taken file that are not yet handed out; a leftover .draining file is read first. */
  const readLines = async (p: string): Promise<string[] | undefined> => {
    try {
      return (await readFile(p, "utf8")).split("\n").filter((l) => l.trim());
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") return undefined;
      throw e;
    }
  };
  return {
    async push(batch) {
      if (!batch.length) return;
      const data = `${batch.map((e) => JSON.stringify(e)).join("\n")}\n`;
      await mkdir(dir, { recursive: true });
      const used = (await sizeOf(outbox)) + (await sizeOf(draining));
      if (used + Buffer.byteLength(data) > maxBytes) {
        throw new Error(`bivrotha outbox full (${maxBytes} bytes): ${outbox}`);
      }
      await appendFile(outbox, data);
    },
    async take(max) {
      let lines = await readLines(draining);
      if (!lines) {
        try {
          await rename(outbox, draining);
        } catch (e) {
          if ((e as { code?: string }).code === "ENOENT") return [];
          throw e;
        }
        lines = (await readLines(draining)) ?? [];
      }
      const head = lines.slice(0, Math.max(1, max));
      const rest = lines.slice(head.length);
      // the rest stays in .draining until it is handed out, so a crash replays it first
      if (rest.length) await writeFile(draining, `${rest.join("\n")}\n`);
      else await rm(draining, { force: true });
      const out: Envelope[] = [];
      for (const l of head) {
        try {
          out.push(JSON.parse(l) as Envelope);
        } catch {
          // a torn last line from a crash mid-append: nothing to recover from it
        }
      }
      return out;
    },
    async size() {
      const n = async (p: string) => (await readLines(p))?.length ?? 0;
      return (await n(outbox)) + (await n(draining));
    },
  };
}
