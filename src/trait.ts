/**
 * PF-13: a trait with its own source, time and confidence. Send it as the value of a key in
 * identify() or traits() with a server key; the edge keeps the plain value as the trait and the
 * rest as its metadata. A public (browser or mobile) key may not send it: 403
 * trait_metadata_server_only.
 */
export type TraitSource = "declared" | "observed" | "inferred";

export interface TraitValueOptions {
  /** declared (the person or you stated it; the default for identify and traits), observed or inferred. */
  source?: TraitSource;
  /** When the value was true; decay runs from it. Default: the event's time. */
  observedAt?: Date | string;
  /** 0 to 1, stored as given. Default: by source (1 declared, 0.9 observed, 0.7 inferred). */
  confidence?: number;
}

export interface TraitValue {
  value: unknown;
  source?: TraitSource;
  observedAt?: string;
  confidence?: number;
}

const SOURCES: readonly string[] = ["declared", "observed", "inferred"];

/**
 * `{plan: traitValue("pro", {source: "observed", observedAt: lastBilledAt, confidence: 0.8})}`.
 * With no option the value is returned unchanged (a bare value already means declared). A null
 * value removes the trait: send null itself, not a wrapper.
 */
export function traitValue(value: unknown, o: TraitValueOptions = {}): unknown {
  if (o.source !== undefined && !SOURCES.includes(o.source)) {
    throw new RangeError(`trait source must be one of ${SOURCES.join(", ")}`);
  }
  if (o.confidence !== undefined && !(o.confidence >= 0 && o.confidence <= 1)) {
    throw new RangeError("trait confidence must be between 0 and 1");
  }
  let observedAt: string | undefined;
  if (o.observedAt !== undefined) {
    const d = new Date(o.observedAt);
    if (Number.isNaN(d.getTime())) throw new RangeError("trait observedAt is not a time");
    observedAt = d.toISOString();
  }
  if (o.source === undefined && observedAt === undefined && o.confidence === undefined) {
    return value;
  }
  const w: TraitValue = { value };
  if (o.source !== undefined) w.source = o.source;
  if (observedAt !== undefined) w.observedAt = observedAt;
  if (o.confidence !== undefined) w.confidence = o.confidence;
  return w;
}
