export interface FieldError {
  path: string;
  rule: string;
  message?: string;
}

/**
 * Every failed call throws this. Mirrors the API error shape
 * `{error, message, fields:[{path, rule}], requestId, docs, retryable, retryAfter}` (API-3, DX-81).
 */
export class BivrothaError extends Error {
  override readonly name: string = "BivrothaError";
  constructor(
    /** HTTP status; 0 for network errors and timeouts. */
    readonly status: number,
    message: string,
    readonly code: string = status ? `http_${status}` : "network_error",
    readonly fields: FieldError[] = [],
    readonly requestId?: string,
    /** Seconds to wait before a retry: the body's `retryAfter`, else the Retry-After header. */
    readonly retryAfter?: number,
    readonly docs?: string,
    /** The body's `retryable`: the server's own answer, when it sent one. */
    private readonly bodyRetryable?: boolean,
  ) {
    super(message);
  }

  /**
   * Whether the same request can succeed later without a change: the body's `retryable` when the
   * server sent it, else (an older server, a proxy's page, a network error) true for 408, 429, 5xx
   * and status 0. `erase_rate_limited` is never retried by the SDK even on an older server: that
   * 429 is the key's hourly cap on erasures, its Retry-After can be most of an hour, so it is
   * thrown at once with `retryAfter` set.
   */
  get retryable(): boolean {
    if (this.code === "erase_rate_limited") return false;
    if (this.bodyRetryable !== undefined) return this.bodyRetryable;
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }

  static async from(res: Response): Promise<BivrothaError> {
    const text = await res.text().catch(() => "");
    let j: {
      error?: unknown;
      code?: unknown;
      message?: unknown;
      fields?: unknown;
      requestId?: unknown;
      docs?: unknown;
      retryable?: unknown;
      retryAfter?: unknown;
      requiredPlan?: unknown;
      feature?: unknown;
    } = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object") j = parsed as typeof j;
    } catch {}
    const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const code = str(j.error) ?? str(j.code) ?? `http_${res.status}`;
    const fields = Array.isArray(j.fields)
      ? j.fields.filter((f): f is FieldError => !!f && typeof f.path === "string")
      : [];
    const args = [
      res.status,
      str(j.message) ?? (text.slice(0, 500) || code),
      code,
      fields,
      str(j.requestId) ?? res.headers.get("x-request-id") ?? undefined,
      positive(j.retryAfter) ?? parseRetryAfter(res.headers.get("retry-after")),
      str(j.docs),
      typeof j.retryable === "boolean" ? j.retryable : undefined,
    ] as const;
    if (code === "plan_upgrade_required") {
      return new PlanUpgradeRequiredError(...args, str(j.requiredPlan), str(j.feature));
    }
    if (res.status === 400 && fields.some((f) => f.rule === "invalid_cursor")) {
      const [s, m, , ...rest] = args;
      return new InvalidCursorError(s, m, "invalid_cursor", ...rest);
    }
    if (code === "server_only") return new ServerOnlyError(...args);
    return new BivrothaError(...args);
  }
}

/** 402 plan_upgrade_required: the org's plan lacks `feature`; upgrade to `requiredPlan`. */
export class PlanUpgradeRequiredError extends BivrothaError {
  override readonly name: string = "PlanUpgradeRequiredError";
  constructor(
    status: number,
    message: string,
    code: string,
    fields: FieldError[],
    requestId: string | undefined,
    retryAfter: number | undefined,
    docs: string | undefined,
    retryable: boolean | undefined,
    readonly requiredPlan?: string,
    readonly feature?: string,
  ) {
    super(status, message, code, fields, requestId, retryAfter, docs, retryable);
  }
}

/** 400 whose fields carry rule invalid_cursor (code "invalid_cursor"): restart paging without a cursor. */
export class InvalidCursorError extends BivrothaError {
  override readonly name: string = "InvalidCursorError";
}

/** 403 server_only: a public key asked about a known user; call from the server with a secret key. */
export class ServerOnlyError extends BivrothaError {
  override readonly name: string = "ServerOnlyError";
}

/** A body's `retryAfter`: a positive number of seconds, else undefined. */
const positive = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;

/** Retry-After as seconds: delta-seconds or an HTTP date. */
export function parseRetryAfter(v: string | null, now = Date.now()): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.max(0, n);
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.max(0, Math.ceil((t - now) / 1000));
}
