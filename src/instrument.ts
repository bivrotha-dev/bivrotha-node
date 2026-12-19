/**
 * Request instrumentation (DX-18, DX-37, DX-92), shared by the edge client and the management
 * client; no dependency. Each attempt carries a client request id (`X-Request-Id`), reports to
 * `onRequest` / `onResponse`; each logical call reports once to `onCall` after its last attempt and,
 * with a `tracer`, is one span whose id travels as `traceparent`.
 */

import type { BivrothaError } from "./errors.js";
import { ROUTES } from "./routes.gen.js";
import { validTraceparent } from "./trace.js";

/** One attempt about to be made. */
export interface RequestInfo {
  /** The route's name (`batch`, `recommend`, `profileFeatures`, `oauth.token`) or the management operationId. */
  op: string;
  method: string;
  url: string;
  path: string;
  /** 0-based: 0 is the first try of the call. The management client does not retry, so it is always 0. */
  attempt: number;
  /** The id sent as `X-Request-Id` on this attempt. */
  requestId: string;
  /** Body size in bytes, when there is a body. */
  bytes?: number;
  client?: "edge" | "admin";
  idempotencyKey?: string;
}

/** The answer to one attempt (status 0 on a network error or timeout). */
export type ResponseInfo = RequestInfo & {
  status: number;
  durationMs: number;
  ok: boolean;
  /** The client will try again (a retryable failure with tries left). */
  willRetry: boolean;
  error?: BivrothaError;
};

/** The whole logical call, reported once after its last attempt: one row per vendor call. */
export interface CallInfo {
  client: "edge" | "admin";
  op: string;
  method: string;
  path: string;
  attempts: number;
  status: number;
  durationMs: number;
  /** The id of the last attempt (the edge returns the same value in X-Request-Id). */
  requestId: string;
  idempotencyKey?: string;
  ok: boolean;
  error?: BivrothaError;
}

/** The part of an OpenTelemetry Span this client uses; `@opentelemetry/api` spans satisfy it as they are. */
export interface TracerSpan {
  setAttribute(key: string, value: string | number | boolean): unknown;
  addEvent(name: string, attributes?: Record<string, string | number | boolean>): unknown;
  setStatus(status: { code: number; message?: string }): unknown;
  end(): void;
  spanContext(): { traceId: string; spanId: string; traceFlags: number };
}

/** The part of an OpenTelemetry Tracer this client uses, typed structurally: no dependency on it. */
export interface Tracer {
  startSpan(name: string, options?: { kind?: number }): TracerSpan;
}

export interface InstrumentOptions {
  /** Before each attempt. A throwing hook never fails the request. */
  onRequest?: (r: RequestInfo) => void;
  /** After each attempt, success or failure. */
  onResponse?: (r: ResponseInfo) => void;
  /** Once per logical call, after the last attempt. */
  onCall?: (c: CallInfo) => void;
  /** Makes the request id of an attempt. Default: a UUIDv7. The edge keeps ids of 8-128 of A-Z a-z 0-9 . _ : - */
  requestId?: () => string;
  /** One span `bivrotha.<op>` per call; its trace context is sent as `traceparent` on every attempt. */
  tracer?: Tracer;
  /** The `traceparent` to send when no `tracer` is set (the caller's own trace context). */
  traceparent?: () => string | undefined;
}

/** What one attempt came to. */
export interface Answer {
  status: number;
  /** The X-Request-Id of the answer, when it had one. */
  requestId?: string | undefined;
  error?: BivrothaError | undefined;
  willRetry: boolean;
}

const CLIENT = 2; // OpenTelemetry SpanKind.CLIENT
const ERROR = 2; // OpenTelemetry SpanStatusCode.ERROR

let table: [string, RegExp][] | undefined;
/**
 * The ROUTES key (`batch`, `recommend`, `profileFeatures`...) of an edge request path; undefined
 * when it matches none. Literal routes win over templated ones that could also match them
 * (`/v1/profiles/lookup` over `/v1/profiles/{subject}`).
 */
export function opOf(_method: string, path: string): string | undefined {
  const p = path.split("?")[0] ?? path;
  table ??= (Object.entries(ROUTES) as [string, string][])
    .sort((a, b) => Number(a[1].includes("{")) - Number(b[1].includes("{")))
    .map(([k, t]): [string, RegExp] => [
      k,
      new RegExp(`^${t.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, "[^/]+")}$`),
    ]);
  return table.find(([, re]) => re.test(p))?.[0];
}

const safe = (f: () => void) => {
  try {
    f();
  } catch {
    // a hook or tracer failure never fails the request
  }
};

/** One logical call: its attempts, its span and its single onCall. */
export class Call {
  #span: TracerSpan | undefined;
  #t0 = performance.now();
  #attempts = 0;
  #rid = "";
  constructor(
    private readonly i: Instrument,
    private readonly c: { op: string; method: string; path: string; idempotencyKey?: string },
  ) {
    const t = i.o.tracer;
    if (t) {
      safe(() => {
        const s = t.startSpan(`bivrotha.${c.op}`, { kind: CLIENT });
        s.setAttribute("http.request.method", c.method);
        s.setAttribute("url.path", c.path);
        if (c.idempotencyKey) s.setAttribute("bivrotha.idempotency_key", c.idempotencyKey);
        this.#span = s;
      });
    }
  }

  /**
   * Stamps the headers of one attempt (request id, traceparent) and reports it to onRequest. Returns
   * the id sent and the function that reports the attempt's answer (call it once).
   */
  begin(
    attempt: number,
    url: string,
    headers: Record<string, string>,
    body: string | undefined,
  ): { id: string; done: (a: Answer) => void } {
    let id: string;
    try {
      id = (this.i.o.requestId ?? this.i.fallbackId)();
    } catch {
      id = this.i.fallbackId();
    }
    headers["x-request-id"] = id;
    const tp = this.#traceparent();
    if (tp) headers.traceparent = tp;
    this.#attempts = attempt + 1;
    this.#rid = id;
    const info: RequestInfo = {
      op: this.c.op,
      method: this.c.method,
      url,
      path: this.c.path,
      attempt,
      requestId: id,
      client: this.i.client,
      ...(body !== undefined ? { bytes: new TextEncoder().encode(body).length } : {}),
      ...(this.c.idempotencyKey ? { idempotencyKey: this.c.idempotencyKey } : {}),
    };
    safe(() => this.i.o.onRequest?.(info));
    const t0 = performance.now();
    const done = (a: Answer) => {
      // the edge echoes the id it kept; a proxy-minted one wins over ours
      const requestId = a.requestId || id;
      this.#rid = requestId;
      const done: ResponseInfo = {
        ...info,
        requestId,
        status: a.status,
        durationMs: performance.now() - t0,
        ok: a.status >= 200 && a.status < 300,
        willRetry: a.willRetry,
        ...(a.error ? { error: a.error } : {}),
      };
      safe(() => this.i.o.onResponse?.(done));
      safe(() =>
        this.#span?.addEvent("bivrotha.attempt", {
          "bivrotha.attempt": attempt,
          "http.response.status_code": a.status,
          "bivrotha.request_id": requestId,
        }),
      );
    };
    return { id, done };
  }

  #traceparent(): string | undefined {
    const s = this.#span;
    if (s) {
      try {
        const c = s.spanContext();
        const flags = ((c.traceFlags ?? 0) & 0xff).toString(16).padStart(2, "0");
        const v = validTraceparent(`00-${c.traceId}-${c.spanId}-${flags}`);
        if (v) return v;
      } catch {
        // fall through to the caller's own
      }
    }
    try {
      return validTraceparent(this.i.o.traceparent?.());
    } catch {
      return undefined;
    }
  }

  /** The call is over: fires onCall once and ends the span. */
  end(status: number, error?: BivrothaError): void {
    const call: CallInfo = {
      client: this.i.client,
      op: this.c.op,
      method: this.c.method,
      path: this.c.path,
      attempts: this.#attempts,
      status,
      durationMs: performance.now() - this.#t0,
      requestId: this.#rid,
      ok: status >= 200 && status < 300,
      ...(this.c.idempotencyKey ? { idempotencyKey: this.c.idempotencyKey } : {}),
      ...(error ? { error } : {}),
    };
    const s = this.#span;
    if (s) {
      safe(() => {
        s.setAttribute("http.response.status_code", status);
        s.setAttribute("bivrotha.request_id", call.requestId);
        s.setAttribute("bivrotha.attempts", call.attempts);
        if (!call.ok) s.setStatus({ code: ERROR, message: error?.message ?? `status ${status}` });
        s.end();
      });
    }
    safe(() => this.i.o.onCall?.(call));
  }
}

/** The hooks and tracer of one client, and the factory of its calls. */
export class Instrument {
  constructor(
    readonly o: InstrumentOptions,
    /** The id maker when `requestId` is not set (the client's UUIDv7). */
    readonly fallbackId: () => string,
    readonly client: "edge" | "admin",
  ) {}

  call(op: string, method: string, path: string, idempotencyKey?: string): Call {
    return new Call(this, { op, method, path, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }
}
