export interface FieldError {
  path: string;
  rule: string;
  message?: string;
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
      details?: unknown;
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
    if (code === "identity_conflict" || code === "identity_frozen")
      return new AliasConflictError(...args, j.details);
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

/** 400 whose fields carry rule invalid_cursor (code "invalid_cursor"): restart paging without a cursor. */
export class InvalidCursorError extends BivrothaError {
  override readonly name: string = "InvalidCursorError";
}

/** 403 server_only: a public key asked about a known user; call from the server with a secret key. */
export class ServerOnlyError extends BivrothaError {
  override readonly name: string = "ServerOnlyError";
}

/** The `details` of a 409 from alias: which ids clashed and why (`AliasConflictDetails`). */
export interface AliasConflictInfo {
  /** identity_conflict: the stored conflict record (c_<n>), the same id the identity debugger lists. */
  conflictId?: string | null;
  /** second_account, different_accounts, limit_reached or shared_device. */
  reason?: "second_account" | "different_accounts" | "limit_reached" | "shared_device";
  /** The account already linked to the anonymous id, then the account in the request. */
  accounts?: string[];
  profiles?: string[];
  /** identity_frozen: the frozen profile, its identifier count and the cap. */
  profileId?: string | null;
  keys?: number;
  cap?: number;
}

/** 409 identity_conflict or identity_frozen from alias; `details` says which ids and why. */
export class AliasConflictError extends BivrothaError {
  override readonly name: string = "AliasConflictError";
  readonly details: AliasConflictInfo;
  constructor(
    status: number,
    message: string,
    code: string,
    fields: FieldError[],
    requestId: string | undefined,
    retryAfter: number | undefined,
    docs: string | undefined,
    details?: unknown,
  ) {
    super(status, message, code, fields, requestId, retryAfter, docs);
    this.details = details && typeof details === "object" ? (details as AliasConflictInfo) : {};
  }
}

/** Retry-After as seconds: delta-seconds or an HTTP date. */
export function parseRetryAfter(v: string | null, now = Date.now()): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.max(0, n);
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.max(0, Math.ceil((t - now) / 1000));
}
