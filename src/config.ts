/**
 * The per-property remote config document (NODE-15, WEB-14), the same one the browser SDK reads:
 * `GET /v1/config`. Unknown fields are ignored so the edge can grow it.
 */
export interface RemoteConfig {
  version?: string;
  /** Stop all collection for this property. */
  killSwitch?: boolean;
  /** Event names to drop. `*` suffix matches a prefix. */
  deny?: string[];
  /** When set, only these event names are sent. */
  allow?: string[];
  /** Keep-rate per event name in [0, 1]; `"*"` is the default. */
  sampling?: Record<string, number>;
  /** Attribute keys removed before sending. */
  redact?: string[];
  batch?: { size?: number; intervalMs?: number };
}

const match = (patterns: readonly string[], name: string) =>
  patterns.some((p) => (p.endsWith("*") ? name.startsWith(p.slice(0, -1)) : p === name));

/** Whether an event is collected under this config. `rand` is injectable for tests. */
export function admits(cfg: RemoteConfig | undefined, event: string, rand = Math.random): boolean {
  if (!cfg) return true;
  if (cfg.killSwitch) return false;
  if (cfg.allow?.length && !match(cfg.allow, event)) return false;
  if (cfg.deny && match(cfg.deny, event)) return false;
  const rate = cfg.sampling?.[event] ?? cfg.sampling?.["*"];
  return rate === undefined || rand() < Math.min(1, Math.max(0, rate));
}

export function redact(cfg: RemoteConfig | undefined, props: Record<string, unknown>) {
  if (!cfg?.redact?.length) return props;
  const out = { ...props };
  for (const k of cfg.redact) delete out[k];
  return out;
}
