// Risk flags (MK-102): the events that move a flag of a person. A flag is a key and a state:
// `set` records an observed entry, `corroborate` confirms the newest observed entry (or all of
// them), `clear` clears every entry of the key. The events carry the purpose security, so the edge
// keeps them for security only; they are for servers (a fraud or fulfilment system), not browsers.
// The helper builds the attributes in the one shape the edge, the engine and every SDK share.
type Attrs = Record<string, unknown>;

/** The event names of the three moves. @since unreleased */
export const RISK_FLAG_EVENTS = {
  set: "risk_flag_set",
  corroborate: "risk_flag_corroborated",
  clear: "risk_flag_cleared",
} as const;

/** @since unreleased */
export type RiskFlagAction = keyof typeof RISK_FLAG_EVENTS;

/** @since unreleased */
export interface RiskFlagInput {
  /** A short reason, an enum value or an internal reference; never free text about the person. */
  reason?: string;
  /** `set` only: an internal reference such as a case id. */
  ref?: string;
  /** `corroborate` only: the id of the event that confirmed the flag. */
  corroboratedByEventId?: string;
  /** `corroborate` only: confirm every observed entry, not only the newest. */
  all?: boolean;
}

const KEY = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The attributes of a risk flag event. Throws a TypeError on a bad key.
 * @since unreleased
 */
export function riskFlagAttrs(
  action: RiskFlagAction,
  key: string,
  input: RiskFlagInput = {},
): Attrs {
  if (typeof key !== "string" || !KEY.test(key))
    throw new TypeError("riskFlag: key is lower-case letters, digits and _ (64 at most)");
  const a: Attrs = { key };
  if (input.reason) a.reason = input.reason;
  if (action === "set" && input.ref) a.ref = input.ref;
  if (action === "corroborate") {
    if (input.corroboratedByEventId) a.corroborated_by_event_id = input.corroboratedByEventId;
    if (input.all) a.all = true;
  }
  return a;
}
