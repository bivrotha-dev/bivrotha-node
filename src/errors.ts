export interface FieldError {
  path: string;
  rule: string;
  message?: string;
}

/** The next step an error names (DX-91): a CLI command, the call that fixes it, the docs page. */
export interface Fix {
  cli?: string;
  api?: { method: string; path: string; headers?: Record<string, string>; body?: object };
  docs: string;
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

/** The plan quota the edge reports to server credentials (Bivrotha-Quota-* headers, DX-89). */
export interface QuotaInfo {
  /** The plan's monthly limit on the meter the call counted against. */
  limit: number;
  /** What is left of it this month, never below 0. */
  remaining: number;
  /** When the meter starts again: the first second of the next UTC month, RFC 3339. */
  resetAt: string;
}

/**
 * A change that touches the call (Bivrotha-Notice, OP-91): a gate, limit, default or price announced
 * for a later day, or a grace period that keeps a feature the plan does not include. The value in
 * force today applies until `effective`.
 */
export interface NoticeInfo {
  /** gating, limits, pricing or default. */
  kind: string;
  /** The first UTC day the change applies (YYYY-MM-DD). */
  effective: string;
  /** The changelog entry that announces it (GET /api/v1/changelog). */
  id?: string;
}

/**
 * Reads the Bivrotha-Notice header of a response, one entry per notice (`<kind>; effective=<date>;
 * id=<changelogId>`); undefined when the answer carried none.
 */
export function parseNotice(h: Headers): NoticeInfo[] | undefined {
  const raw = h.get("bivrotha-notice");
  if (!raw) return undefined;
  const out: NoticeInfo[] = [];
  for (const part of raw.split(/,\s*(?=[a-z]+;)/)) {
    const [kind, ...params] = part.split(";").map((x) => x.trim());
    const effective = params.find((x) => x.startsWith("effective="))?.slice(10);
    const id = params.find((x) => x.startsWith("id="))?.slice(3);
    if (kind && effective) out.push({ kind, effective, ...(id ? { id } : {}) });
  }
  return out.length ? out : undefined;
}

/** Reads the Bivrotha-Quota-* headers of a response; undefined when the edge sent none. */
export function parseQuota(h: Headers): QuotaInfo | undefined {
  const num = (k: string) => {
    const v = h.get(k);
    return v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined;
  };
  const limit = num("bivrotha-quota-limit");
  const remaining = num("bivrotha-quota-remaining");
  const resetAt = h.get("bivrotha-quota-reset");
  if (limit === undefined || remaining === undefined || !resetAt) return undefined;
  return { limit, remaining, resetAt };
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
 * `{error, message, fields:[{path, rule}], requestId, docs, retryable, retryAfter}` (API-3, DX-81).
 * `fix` is the body's next step when its code has one (DX-91): `fix.api` is the call to make,
 * `fix.cli` the command, `fix.docs` the page.
 */
export class BivrothaError extends Error {
  override readonly name: string = "BivrothaError";
  readonly fix?: Fix;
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
   * thrown at once with `retryAfter` set. `quota_exceeded` is never retried either (OP-45): the
   * quota is used up until `resetsAt`, however old the server that answers.
   */
  get retryable(): boolean {
    if (this.code === "erase_rate_limited" || this.code === "quota_exceeded") return false;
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
      fix?: unknown;
      requiredPlan?: unknown;
      feature?: unknown;
      resource?: unknown;
      used?: unknown;
      plan?: unknown;
      upgradeUrl?: unknown;
      scope?: unknown;
      limit?: unknown;
      burst?: unknown;
      retryAfterMs?: unknown;
      details?: unknown;
      resyncFrom?: unknown;
      retentionDays?: unknown;
      region?: unknown;
      edgeRegion?: unknown;
      endpoint?: unknown;
      routes?: unknown;
      meter?: unknown;
      resetsAt?: unknown;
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
    const fix = asFix(j.fix);
    const withFix = <E extends BivrothaError>(e: E): E => (fix ? Object.assign(e, { fix }) : e);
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
      return withFix(new PlanUpgradeRequiredError(...args, str(j.requiredPlan), str(j.feature)));
    }
    if (code === "plan_limit_reached") {
      const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
      return withFix(
        new PlanLimitReachedError(...args, {
          resource: str(j.resource),
          limit: n(j.limit),
          used: n(j.used),
          plan: str(j.plan),
          upgradeUrl: str(j.upgradeUrl),
        }),
      );
    }
    if (res.status === 400 && fields.some((f) => f.rule === "invalid_cursor")) {
      const [s, m, , ...rest] = args;
      return withFix(new InvalidCursorError(s, m, "invalid_cursor", ...rest));
    }
    if (res.status === 410 && code === "cursor_expired")
      return withFix(new CursorExpiredError(...args, j.resyncFrom, j.retentionDays));
    if (code === "server_only") return withFix(new ServerOnlyError(...args));
    if (res.status === 421 && code === "wrong_region") {
      return withFix(
        new WrongRegionError(...args, str(j.region) ?? "", str(j.edgeRegion), str(j.endpoint)),
      );
    }
    if (code === "batch_not_atomic") {
      const routes = Array.isArray(j.routes)
        ? j.routes.filter((r): r is BatchRoute => !!r && typeof r.path === "string")
        : [];
      return withFix(new BatchNotAtomicError(...args, routes));
    }
    if (res.status === 429 && code === "rate_limited") {
      const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
      return withFix(
        new RateLimitError(...args, {
          scope: str(j.scope),
          limit: n(j.limit),
          burst: n(j.burst),
          retryAfterMs: n(j.retryAfterMs),
          rateLimit: parseRateLimit(res.headers),
        }),
      );
    }
    if (res.status === 429 && code === "quota_exceeded") {
      const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
      return withFix(
        new QuotaExceededError(...args, {
          meter: str(j.meter),
          scope: str(j.scope),
          limit: n(j.limit),
          used: n(j.used),
          resetsAt: str(j.resetsAt),
          upgradeUrl: str(j.upgradeUrl),
        }),
      );
    }
    if (code === "identity_conflict" || code === "identity_frozen" || code === "target_exists")
      return withFix(new AliasConflictError(...args, j.details));
    return withFix(new BivrothaError(...args));
  }
}

/** The body's `fix` when it has the shape of one (a `docs` string), else undefined. */
const asFix = (v: unknown): Fix | undefined =>
  v && typeof v === "object" && typeof (v as { docs?: unknown }).docs === "string"
    ? (v as Fix)
    : undefined;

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

/**
 * 402 plan_limit_reached: the org's plan allows `limit` of `resource` (a kind such as
 * `properties_prod`, `properties_non_prod` or `custom_schemas`) and it already has `used`. Existing
 * resources are untouched; only the create is refused. `upgradeUrl` is where to change plan.
 */
export class PlanLimitReachedError extends BivrothaError {
  override readonly name: string = "PlanLimitReachedError";
  readonly resource?: string;
  readonly limit?: number;
  readonly used?: number;
  readonly plan?: string;
  readonly upgradeUrl?: string;
  constructor(
    status: number,
    message: string,
    code: string,
    fields: FieldError[],
    requestId: string | undefined,
    retryAfter: number | undefined,
    docs: string | undefined,
    retryable: boolean | undefined,
    detail: {
      resource?: string | undefined;
      limit?: number | undefined;
      used?: number | undefined;
      plan?: string | undefined;
      upgradeUrl?: string | undefined;
    } = {},
  ) {
    super(status, message, code, fields, requestId, retryAfter, docs, retryable);
    if (detail.resource !== undefined) this.resource = detail.resource;
    if (detail.limit !== undefined) this.limit = detail.limit;
    if (detail.used !== undefined) this.used = detail.used;
    if (detail.plan !== undefined) this.plan = detail.plan;
    if (detail.upgradeUrl !== undefined) this.upgradeUrl = detail.upgradeUrl;
  }
}

/**
 * 429 rate_limited from the edge: `scope` names the bucket that refused, `limit` is its refill in
 * requests per second, `burst` its capacity and `retryAfterMs` how long until one request would pass.
 * The client already waits that long before it retries; `rateLimit` is the RateLimit-* headers.
 * `scope` is `group` when one group (a store, a seller) has used its share of the organisation's
 * rate: only requests and events about that group are refused (`groupLimited`), and the others
 * in the same second go through. In a batch such an event is a `rejected` receipt with reason
 * `rate_limited` instead of an error.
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
    retryable: boolean | undefined,
    detail: {
      scope?: string | undefined;
      limit?: number | undefined;
      burst?: number | undefined;
      retryAfterMs?: number | undefined;
      rateLimit?: RateLimitInfo | undefined;
    } = {},
  ) {
    super(status, message, code, fields, requestId, retryAfter, docs, retryable);
    if (detail.scope !== undefined) this.scope = detail.scope;
    if (detail.limit !== undefined) this.limit = detail.limit;
    if (detail.burst !== undefined) this.burst = detail.burst;
    if (detail.retryAfterMs !== undefined) this.retryAfterMs = detail.retryAfterMs;
    if (detail.rateLimit !== undefined) this.rateLimit = detail.rateLimit;
  }

  /** True when the group the call was about, not the organisation or the key, has used its share (MK-16). */
  get groupLimited(): boolean {
    return this.scope === "group";
  }
}

/**
 * 429 quota_exceeded (OP-45): the plan's monthly quota on `meter` is used up. `scope` is `plan`,
 * `dev_allowance`, `spend_cap` (the org's monthly spend cap), `property_budget` or `key_budget` (a lookup
 * budget the org set on the property or key that called; another one still answers) or `org_sub_limit` (an org of an
 * org group used its own monthly cap while the group's pool has room; only that org is refused), `limit` the quota or
 * budget, `used` what was used, `resetsAt` when the meter starts again (the
 * first instant of the next UTC month) and `upgradeUrl` the billing page. Never retried (`retryable` is
 * false): `retryAfter` is the seconds until `resetsAt`, for the caller to decide, not for a retry loop.
 */
export class QuotaExceededError extends BivrothaError {
  override readonly name: string = "QuotaExceededError";
  readonly meter?: string;
  readonly scope?: string;
  readonly limit?: number;
  readonly used?: number;
  readonly resetsAt?: string;
  readonly upgradeUrl?: string;
  constructor(
    status: number,
    message: string,
    code: string,
    fields: FieldError[],
    requestId: string | undefined,
    retryAfter: number | undefined,
    docs: string | undefined,
    retryable: boolean | undefined,
    detail: {
      meter?: string | undefined;
      scope?: string | undefined;
      limit?: number | undefined;
      used?: number | undefined;
      resetsAt?: string | undefined;
      upgradeUrl?: string | undefined;
    } = {},
  ) {
    super(status, message, code, fields, requestId, retryAfter, docs, retryable);
    if (detail.meter !== undefined) this.meter = detail.meter;
    if (detail.scope !== undefined) this.scope = detail.scope;
    if (detail.limit !== undefined) this.limit = detail.limit;
    if (detail.used !== undefined) this.used = detail.used;
    if (detail.resetsAt !== undefined) this.resetsAt = detail.resetsAt;
    if (detail.upgradeUrl !== undefined) this.upgradeUrl = detail.upgradeUrl;
  }
}

/**
 * 421 wrong_region (CS-56): the property is pinned to another region than the edge you reached.
 * Never retried. The client that met it stops (its flusher and queue) and fails every later edge
 * call with this same error until you build a new client. Nothing follows `endpoint` on its own:
 * set the `region` option to `region` and restart.
 */
export class WrongRegionError extends BivrothaError {
  override readonly name: string = "WrongRegionError";
  constructor(
    status: number,
    message: string,
    code: string,
    fields: FieldError[],
    requestId: string | undefined,
    retryAfter: number | undefined,
    docs: string | undefined,
    retryable: boolean | undefined,
    /** The region the property is pinned to (use it as the `region` option). */
    readonly region: string,
    /** The region of the edge that refused the call. */
    readonly edgeRegion?: string,
    /** The pinned region's edge base URL. */
    readonly endpoint?: string,
  ) {
    // the edge says retryable=false; an older body without it is still never worth repeating
    super(status, message, code, fields, requestId, retryAfter, docs, retryable ?? false);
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

/** A request of a batch: `id` as the caller gave it. */
export interface BatchRoute {
  id?: string;
  method: string;
  path: string;
}

/**
 * 409 batch_not_atomic: an `atomic` batch holds requests that write outside the database, which a
 * rollback cannot undo. `routes` names them; nothing was changed.
 */
export class BatchNotAtomicError extends BivrothaError {
  override readonly name: string = "BatchNotAtomicError";
  constructor(
    status: number,
    message: string,
    code: string,
    fields: FieldError[],
    requestId: string | undefined,
    retryAfter: number | undefined,
    docs: string | undefined,
    retryable: boolean | undefined,
    readonly routes: BatchRoute[] = [],
  ) {
    super(status, message, code, fields, requestId, retryAfter, docs, retryable);
  }
}

/** A body's `retryAfter`: a positive number of seconds, else undefined. */
const positive = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;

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

/** 409 identity_conflict, identity_frozen or target_exists (account id change) from alias or rekey; `details` says which ids and why. */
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
    retryable: boolean | undefined,
    details?: unknown,
  ) {
    super(status, message, code, fields, requestId, retryAfter, docs, retryable);
    this.details = details && typeof details === "object" ? (details as AliasConflictInfo) : {};
  }
}

/**
 * Where to continue after a change-feed cursor expired (PF-108).
 * @since unreleased
 */
export interface ResyncFrom {
  /** Pass as `after`: the highest change id that was removed, so the next read returns every row still kept. */
  after: string;
  /** Time of the oldest row still kept (RFC 3339); changes before it are gone. */
  at: string;
}

/**
 * 410 cursor_expired from `changes()` or the stream: the cursor is older than the 7 days of changes
 * the feed keeps, so changes after it were removed. Read the state of the people you follow again,
 * then continue from `resyncFrom.after` (or use `changeStream({ onExpired: "resync" })`).
 * @since unreleased
 */
export class CursorExpiredError extends BivrothaError {
  override readonly name: string = "CursorExpiredError";
  readonly resyncFrom: ResyncFrom;
  /** How long the feed keeps changes, in days. */
  readonly retentionDays: number;
  constructor(
    status: number,
    message: string,
    code: string,
    fields: FieldError[],
    requestId: string | undefined,
    retryAfter: number | undefined,
    docs: string | undefined,
    retryable: boolean | undefined,
    resyncFrom?: unknown,
    retentionDays?: unknown,
  ) {
    super(status, message, code, fields, requestId, retryAfter, docs, retryable);
    const r = (resyncFrom ?? {}) as Partial<ResyncFrom>;
    this.resyncFrom = { after: String(r.after ?? "0"), at: String(r.at ?? "") };
    this.retentionDays = typeof retentionDays === "number" ? retentionDays : 7;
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
