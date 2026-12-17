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
  override readonly name = "BivrothaError";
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

  /** True for 408, 429, 5xx and network errors: the SDK retries these. */
  get retryable(): boolean {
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
    return new BivrothaError(
      res.status,
      str(j.message) ?? (text.slice(0, 500) || code),
      code,
      fields,
      str(j.requestId) ?? res.headers.get("x-request-id") ?? undefined,
      parseRetryAfter(res.headers.get("retry-after")),
      str(j.docs),
    );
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
