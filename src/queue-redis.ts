/**
 * Durable queue in Redis: `import { redisQueueStore } from "@bivrotha/node/queue-redis"`.
 * The client is typed by shape, so any client with these three methods works and no client
 * library is a dependency of this package. For a client with other method casing, adapt it:
 * `{ rpush: (k, ...v) => c.rPush(k, v), lpop: (k, n) => c.lPopCount(k, n), llen: (k) => c.lLen(k) }`.
 */
import type { Envelope, QueueStore } from "./index.js";

/** @since unreleased */
export interface RedisListClient {
  rpush(key: string, ...values: string[]): Promise<number>;
  lpop(key: string, count: number): Promise<string[] | null>;
  llen(key: string): Promise<number>;
}

/** @since unreleased */
export interface RedisQueueOptions {
  /**
   * The list key. Default `bivrotha:outbox`.
   * @since unreleased
   */
  key?: string;
  /**
   * Refuse a push that would take the list past this many envelopes. Default 100 000.
   * @since unreleased
   */
  maxLen?: number;
}

/** @since unreleased */
export function redisQueueStore(
  client: RedisListClient,
  { key = "bivrotha:outbox", maxLen = 100_000 }: RedisQueueOptions = {},
): QueueStore {
  return {
    async push(batch) {
      if (!batch.length) return;
      if ((await client.llen(key)) + batch.length > maxLen) {
        throw new Error(`bivrotha outbox full (${maxLen} envelopes): ${key}`);
      }
      await client.rpush(key, ...batch.map((e) => JSON.stringify(e)));
    },
    async take(max) {
      const raw = (await client.lpop(key, Math.max(1, max))) ?? [];
      const out: Envelope[] = [];
      for (const s of raw) {
        try {
          out.push(JSON.parse(s) as Envelope);
        } catch {
          // not an envelope: skip it rather than wedge the queue
        }
      }
      return out;
    },
    size: () => client.llen(key),
  };
}
