/** Edge read deadlines and timing (OP-63): `timeoutMs` on a read, `fallback` and `serverTiming` on its result. */

/** The edge's `Server-Timing: edge;dur=<ms>, engine;dur=<ms>`: time in the engine, and everything else at the edge. */
export interface ServerTiming {
  edgeMs: number;
  engineMs: number;
}

/**
 * What a read says about how it was served. `fallback: "deadline"` means the call carried
 * `timeoutMs` and the engine was slower: the result is the empty, non-personal shape of the route,
 * not "no data". `serverTiming` is the edge's own timing, to subtract from your measured round trip.
 */
export interface ReadMeta {
  fallback?: "deadline";
  /**
   * `"spend_cap"`: the org's spend cap is reached and its `onCap` is `non_personal` (OP-38): no profile was
   * read, the answer is the empty or non-personal shape of the route (`personalized` is false) and the
   * call is not counted as a lookup. With `block_reads` the same call throws `QuotaExceededError` with
   * `scope: "spend_cap"`.
   */
  reason?: "spend_cap";
  serverTiming?: ServerTiming;
}

/** The lowest and highest `timeoutMs` the edge accepts. */
export const TIMEOUT_MS_MIN = 20;
export const TIMEOUT_MS_MAX = 3000;
/** How long past `timeoutMs` the client waits for the edge's own answer before it gives up. */
export const ABORT_MARGIN_MS = 50;

/** Throws a TypeError for a timeoutMs the edge would refuse (20..3000, an integer). */
export function checkTimeoutMs(ms: number | undefined): number | undefined {
  if (ms === undefined) return undefined;
  if (!Number.isInteger(ms) || ms < TIMEOUT_MS_MIN || ms > TIMEOUT_MS_MAX)
    throw new TypeError(`timeoutMs must be an integer from ${TIMEOUT_MS_MIN} to ${TIMEOUT_MS_MAX}`);
  return ms;
}

/** `path` with ?timeoutMs= added when set. */
export function withTimeoutMs(path: string, ms: number | undefined): string {
  return ms === undefined ? path : `${path}${path.includes("?") ? "&" : "?"}timeoutMs=${ms}`;
}

/** Reads a Server-Timing header value; undefined when it has no edge and engine part. */
export function parseServerTiming(value: string | null | undefined): ServerTiming | undefined {
  if (!value) return undefined;
  const dur = (name: string) => {
    const m = new RegExp(`(?:^|,)\\s*${name};dur=([0-9.]+)`).exec(value);
    return m ? Number(m[1]) : undefined;
  };
  const edgeMs = dur("edge");
  const engineMs = dur("engine");
  return edgeMs === undefined || engineMs === undefined ? undefined : { edgeMs, engineMs };
}

/** `body` with `serverTiming` from the response headers (and `fallback` from the body or header). */
export function withReadMeta<T>(body: T, headers: Headers): T & ReadMeta {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return body as T & ReadMeta;
  const serverTiming = parseServerTiming(headers.get("server-timing"));
  const deadline = headers.get("x-bivrotha-fallback") === "deadline";
  if (!serverTiming && !deadline) return body as T & ReadMeta;
  return {
    ...body,
    ...(deadline ? { fallback: "deadline" as const } : {}),
    ...(serverTiming ? { serverTiming } : {}),
  };
}
