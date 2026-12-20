// The `touch` event (MK-53): a named touch of a person by something that is not an ad click (a
// partner, a referral or affiliate code, a creator link, a live show, a giveaway). `type` names a
// touch type the organisation declared; `id` names the partner, code or campaign link, never a
// person. The helper builds the attributes in the one shape every SDK, the edge and the engine share.
type Attrs = Record<string, unknown>;

/**
 * The longest id a touch names.
 * @since unreleased
 */
export const TOUCH_ID_MAX = 256;

/** @since unreleased */
export interface TouchInput {
  /** The campaign of the touch (a show, a post, a drop). */
  campaign?: string;
  /** Free-form string details kept with the touch. */
  meta?: Record<string, string>;
}

/**
 * The attributes of a `touch` event. Throws a TypeError on a bad type or id.
 * @since unreleased
 */
export function touchAttrs(type: string, id: string, input: TouchInput = {}): Attrs {
  if (typeof type !== "string" || !/^[a-z][a-z0-9_]{0,31}$/.test(type))
    throw new TypeError("touch: type is a lower-case name of up to 32 letters, digits or _");
  if (typeof id !== "string" || id.trim() === "" || id.length > TOUCH_ID_MAX)
    throw new TypeError(`touch: id is 1 to ${TOUCH_ID_MAX} characters`);
  const a: Attrs = { type, id };
  if (input.campaign) a.campaign = input.campaign;
  if (input.meta && Object.keys(input.meta).length) a.meta = input.meta;
  return a;
}
