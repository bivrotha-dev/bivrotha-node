/**
 * W3C trace context for events (DX-107). The edge keeps a valid `traceparent` beside the event's
 * receipt (GET /v1/events/{id} returns traceId) and drops an invalid one with a warning, so the SDK
 * sends only values that pass the same check.
 */
const TRACEPARENT = /^[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

/** The traceparent when it is valid W3C trace context (lowercase hex, ids not all zero), else undefined. */
export function validTraceparent(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const m = TRACEPARENT.exec(v);
  if (!m || v.startsWith("ff-") || !/[1-9a-f]/.test(m[1] ?? "") || !/[1-9a-f]/.test(m[2] ?? "")) {
    return undefined;
  }
  return v;
}

type OtelSpan = { spanContext?: () => { traceId?: string; spanId?: string; traceFlags?: number } };
type OtelGlobal = {
  context?: { active?: () => { getValue?: (key: symbol) => unknown } };
};

/**
 * The traceparent of the active OpenTelemetry span, read through the global the OpenTelemetry API
 * registers (`Symbol.for("opentelemetry.js.api.1")`); no dependency on it. Undefined when the API is
 * not loaded or no span is active.
 */
export function activeTraceparent(): string | undefined {
  try {
    const api = (globalThis as Record<symbol, unknown>)[Symbol.for("opentelemetry.js.api.1")] as
      | OtelGlobal
      | undefined;
    const span = api?.context
      ?.active?.()
      ?.getValue?.(Symbol.for("OpenTelemetry Context Key SPAN")) as OtelSpan | undefined;
    const c = span?.spanContext?.();
    if (!c?.traceId || !c.spanId) return undefined;
    const flags = ((c.traceFlags ?? 0) & 0xff).toString(16).padStart(2, "0");
    return validTraceparent(`00-${c.traceId}-${c.spanId}-${flags}`);
  } catch {
    return undefined;
  }
}

/** The first valid traceparent of the candidates, then the active OpenTelemetry span's. */
export function pickTraceparent(...candidates: (string | undefined)[]): string | undefined {
  for (const c of candidates) {
    const v = validTraceparent(c);
    if (v) return v;
  }
  return activeTraceparent();
}
