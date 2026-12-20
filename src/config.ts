/**
 * The per-property remote config document (NODE-15, WEB-14), the same one the browser SDK reads:
 * `GET /v1/sdk-config` (schema: app/src/domain/sdk-config/model.ts). Only the fields that steer
 * server-side collection are typed; unknown fields are ignored so the document can grow.
 */
export interface RemoteConfig {
  /**
   * The region policy of the caller, added by the edge per request (read-only: a saved document with
   * it is refused, 422 consent_is_derived). country, subdivision, policyRegion, mode (opt_in|opt_out),
   * defaultPurposes, honorGpc, gpcRemoves, honorDnt, dntRemoves. Never cached.
   */
  consent?: Record<string, unknown>;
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
  /**
   * Version guidance per SDK name (`provenance.sdk`, here `bivrotha-node`). Below `minSupported`
   * the SDK warns once per process (`sdk_below_min_supported`), below `recommended` it logs one
   * line (`sdk_update_recommended`); neither stops sending. See `sdkStatus()`.
   */
  sdkVersions?: Record<string, { minSupported?: string; recommended?: string; message?: string }>;
}

export type SdkStatusName = "ok" | "update_recommended" | "below_min_supported";

/** What `sdkStatus()` returns: this SDK against the version guidance of the remote config. */
export interface SdkStatus {
  name: string;
  version: string;
  status: SdkStatusName;
  minSupported: string | null;
  recommended: string | null;
}

export const STABILITY_URL = "https://bivrotha.com/docs/sdk-stability";

const triple = (v: string): number[] => {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : [0, 0, 0];
};

/** Orders two semver strings (-1, 0, 1) by number; a prerelease sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const x = triple(a);
  const y = triple(b);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] as number) - (y[i] as number);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return a.includes("-") === b.includes("-") ? 0 : a.includes("-") ? -1 : 1;
}

/** This SDK's standing against `sdkVersions[name]`; `ok` when the config has no entry for it. */
export function sdkStatusOf(
  cfg: RemoteConfig | undefined,
  name: string,
  version: string,
): SdkStatus {
  const g = cfg?.sdkVersions?.[name];
  const minSupported = g?.minSupported ?? null;
  const recommended = g?.recommended ?? null;
  let status: SdkStatusName = "ok";
  if (minSupported && compareVersions(version, minSupported) < 0) status = "below_min_supported";
  else if (recommended && compareVersions(version, recommended) < 0) status = "update_recommended";
  return { name, version, status, minSupported, recommended };
}

/** Codes already logged by this process: one line per code however often the config reloads. */
const told = new Set<string>();

/** Forgets what was logged (tests). */
export const resetSdkVersionNotices = (): void => told.clear();

/** The line a status calls for, or undefined (`ok`, or already told). Marks it as told. */
export function sdkVersionNotice(
  cfg: RemoteConfig | undefined,
  st: SdkStatus,
): { level: "warn" | "info"; line: string } | undefined {
  if (st.status === "ok") return undefined;
  const below = st.status === "below_min_supported";
  const code = below ? "sdk_below_min_supported" : "sdk_update_recommended";
  if (told.has(code)) return undefined;
  told.add(code);
  const message = cfg?.sdkVersions?.[st.name]?.message;
  const need = below
    ? `is older than the oldest supported version ${st.minSupported}`
    : `is older than the recommended version ${st.recommended}`;
  return {
    level: below ? "warn" : "info",
    line: `bivrotha: ${code}: ${st.name} ${st.version} ${need}.${message ? ` ${message}` : ""} ${STABILITY_URL}`,
  };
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
