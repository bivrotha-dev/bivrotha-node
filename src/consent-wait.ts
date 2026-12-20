import { BivrothaError } from "./errors.js";

/** Where a consent answer holds (CS-13). `group:<id>` revokes one group's opt-in receipts. */
export type ConsentScope = "property" | "org";

/**
 * Wait until a consent write is in force (CS-15). `true` waits up to the server default (5 s);
 * a number is the longest wait in milliseconds, at most 10000.
 */
export type ConsentWait = boolean | number;

/** The query a wait adds to a write: `?wait=1[&waitMs=n]`, or nothing. */
export function waitQuery(wait: ConsentWait | undefined): string {
  if (!wait) return "";
  return typeof wait === "number" ? `?wait=1&waitMs=${Math.round(wait)}` : "?wait=1";
}

/**
 * Thrown when a write sent with `wait` was accepted but not in force before the wait ran out
 * (HTTP 202, `applied: false`). The change is still queued: poll `consent.get` or retry with the
 * same `changeId` as the idempotency key.
 */
export class ConsentWaitTimeoutError extends BivrothaError {
  override readonly name: string = "ConsentWaitTimeoutError";
  constructor(
    /** The change that was accepted but not yet applied. */
    readonly changeId: string,
    /** How long the server waited, in milliseconds, when it said. */
    readonly waitedMs?: number,
  ) {
    super(
      202,
      `consent change ${changeId} was accepted but not applied before the wait ran out`,
      "consent_wait_timeout",
      [],
      undefined,
      1,
    );
  }
}

/** The answer of a write sent with `wait`: returned when applied, else a ConsentWaitTimeoutError. */
export function applied<T extends { applied?: boolean; changeId?: string }>(
  r: T | undefined,
  wait: ConsentWait | undefined,
): T | undefined {
  if (wait && r && r.applied === false)
    throw new ConsentWaitTimeoutError(
      r.changeId ?? "",
      typeof wait === "number" ? wait : undefined,
    );
  return r;
}
