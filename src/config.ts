/**
 * The per-property remote config document (NODE-15, WEB-14), the same one the browser SDK reads:
 * `GET /v1/sdk-config` (schema: app/src/domain/sdk-config/model.ts). Only the fields that steer
 * server-side collection are typed; unknown fields are ignored so the document can grow.
 */
export interface RemoteConfig {
  /** `false` is the kill switch: stop all collection for this property. */
  enabled?: boolean;
  /** Events switched off (globs, `*` matches any run). Checked first. */
  disabledEvents?: string[];
  /** When set, only matching event names are sent. */
  allowEvents?: string[];
  /** Event names to drop (globs). */
  denyEvents?: string[];
  /** Keep-rate in [0, 1] per event name, and a default for the rest. */
  sampling?: { default?: number; events?: Record<string, number> };
  /** Attribute keys removed before sending. */
  redact?: string[];
  batch?: { size?: number; intervalMs?: number };
}

/** Same glob as the browser SDK: `*` matches any run of characters. */
export function globMatch(pattern: string, s: string): boolean {
  const re = pattern
    .split("*")
    .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${re}$`).test(s);
}

const match = (patterns: readonly string[] | undefined, name: string) =>
  !!patterns?.some((p) => globMatch(p, name));

/** Whether an event is collected under this config (browser order: kill, disabled, allow, deny, sampling). */
export function admits(cfg: RemoteConfig | undefined, event: string, rand = Math.random): boolean {
  if (!cfg) return true;
  if (cfg.enabled === false) return false;
  if (match(cfg.disabledEvents, event)) return false;
  if (cfg.allowEvents?.length && !match(cfg.allowEvents, event)) return false;
  if (match(cfg.denyEvents, event)) return false;
  const rate = cfg.sampling?.events?.[event] ?? cfg.sampling?.default;
  return rate === undefined || rand() < Math.min(1, Math.max(0, rate));
}

export function redact(cfg: RemoteConfig | undefined, props: Record<string, unknown>) {
  if (!cfg?.redact?.length) return props;
  const out = { ...props };
  for (const k of cfg.redact) delete out[k];
  return out;
}
