export interface FieldError {
  path: string;
  rule: string;
  message?: string;
}

/** What the edge says about the rate-limit bucket a request was counted in (RateLimit-* headers). */
export interface RateLimitInfo {
  /** Capacity (burst) of the tightest bucket. */
  limit: number;
  /** Whole requests left in it. */
  remaining: number;
  /** Seconds until it is full again. */
  resetSeconds: number;
  /** The bucket: property, ip, org, org_dev, origin, import_property, import_org or lookalike. */
  scope?: string;
}

/** Reads the RateLimit-* headers of a response; undefined when the edge sent none. */
export function parseRateLimit(h: Headers): RateLimitInfo | undefined {
  const num = (k: string) => {
    const v = h.get(k);
    return v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined;
  };
  const limit = num("ratelimit-limit");
  const remaining = num("ratelimit-remaining");
  const resetSeconds = num("ratelimit-reset");
  if (limit === undefined || remaining === undefined || resetSeconds === undefined) {
    return undefined;
  }
  const scope = /name="([a-z_]+)"/.exec(h.get("ratelimit-policy") ?? "")?.[1];
  return { limit, remaining, resetSeconds, ...(scope ? { scope } : {}) };
}

/**
 * Every failed call throws this. Mirrors the API error shape
 * `{error, message, fields:[{path, rule}], requestId, docs}` (API-3).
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
    /** Seconds the server asked us to wait (Retry-After). */
    readonly retryAfter?: number,
    readonly docs?: string,
  ) {
    super(message);
  }

  /**
   * True for 408, 429, 5xx and network errors: the SDK retries these. Not `erase_rate_limited`:
   * that 429 is the key's hourly cap on erasures, its Retry-After can be most of an hour, so it is
   * thrown at once with `retryAfter` set.
   */
  get retryable(): boolean {
    if (this.code === "erase_rate_limited") return false;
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
      requiredPlan?: unknown;
      feature?: unknown;
      scope?: unknown;
      limit?: unknown;
      burst?: unknown;
      retryAfterMs?: unknown;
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
      parseRetryAfter(res.headers.get("retry-after")),
      str(j.docs),
    ] as const;
    if (code === "plan_upgrade_required") {
      return new PlanUpgradeRequiredError(...args, str(j.requiredPlan), str(j.feature));
    }
    if (res.status === 400 && fields.some((f) => f.rule === "invalid_cursor")) {
      const [s, m, , ...rest] = args;
      return new InvalidCursorError(s, m, "invalid_cursor", ...rest);
    }
    if (code === "server_only") return new ServerOnlyError(...args);
    if (res.status === 429 && code === "rate_limited") {
      const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
      return new RateLimitError(...args, {
        scope: str(j.scope),
        limit: n(j.limit),
        burst: n(j.burst),
        retryAfterMs: n(j.retryAfterMs),
        rateLimit: parseRateLimit(res.headers),
      });
    }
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
    readonly requiredPlan?: string,
    readonly feature?: string,
  ) {
    super(status, message, code, fields, requestId, retryAfter, docs);
  }
}

/**
 * 429 rate_limited from the edge: `scope` names the bucket that refused, `limit` is its refill in
 * requests per second, `burst` its capacity and `retryAfterMs` how long until one request would pass.
 * The client already waits that long before it retries; `rateLimit` is the RateLimit-* headers.
 */
export class RateLimitError extends BivrothaError {
  override readonly name: string = "RateLimitError";
  readonly scope?: string;
  readonly limit?: number;
  readonly burst?: number;
  readonly retryAfterMs?: number;
  readonly rateLimit?: RateLimitInfo;
  constructor(
    status: number,
    message: string,
    code: string,
    fields: FieldError[],
    requestId: string | undefined,
    retryAfter: number | undefined,
    docs: string | undefined,
    detail: {
      scope?: string | undefined;
      limit?: number | undefined;
      burst?: number | undefined;
      retryAfterMs?: number | undefined;
      rateLimit?: RateLimitInfo | undefined;
    } = {},
  ) {
    super(status, message, code, fields, requestId, retryAfter, docs);
    if (detail.scope !== undefined) this.scope = detail.scope;
    if (detail.limit !== undefined) this.limit = detail.limit;
    if (detail.burst !== undefined) this.burst = detail.burst;
    if (detail.retryAfterMs !== undefined) this.retryAfterMs = detail.retryAfterMs;
    if (detail.rateLimit !== undefined) this.rateLimit = detail.rateLimit;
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

/** Retry-After as seconds: delta-seconds or an HTTP date. */
export function parseRetryAfter(v: string | null, now = Date.now()): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.max(0, n);
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.max(0, Math.ceil((t - now) / 1000));
}
