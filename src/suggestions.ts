// Feedback on generated suggestions (MK-93): the props the helpers take and the attributes they send.

/**
 * What every suggestion event names (MK-93): which suggestion, of which product surface, by which model.
 *
 * @since unreleased
 */
export interface SuggestionProps {
  /** Your id for one generated suggestion; every event of it carries the same one. */
  suggestionId: string;
  /** The product surface, for example `listing_draft` or `reply`. */
  feature: string;
  /** The model that wrote it. */
  model?: string;
  /** The variant the visitor was in, from the flag. */
  variant?: string;
  /** The flag key that assigned the variant; the report binds the experiment through it. */
  flagKey?: string;
  /** The item the suggestion is about. */
  itemId?: string;
}

/**
 * `suggestion_edited` (MK-93): which fields the person changed and how far the text moved. Never the text itself.
 *
 * @since unreleased
 */
export interface SuggestionEditedProps extends SuggestionProps {
  /** The names of the fields that changed, for example `["title", "price"]`. */
  fields?: string[];
  /** 0 or more, in the unit you choose and keep (characters, tokens). */
  editDistance?: number;
}

/**
 * The closed list of reasons for `suggestion_rejected` (MK-93).
 *
 * @since unreleased
 */
export type SuggestionRejectReason =
  | "wrong"
  | "irrelevant"
  | "tone"
  | "too_long"
  | "too_short"
  | "unsafe"
  | "duplicate"
  | "other";

/**
 * `suggestion_rejected` (MK-93).
 *
 * @since unreleased
 */
export interface SuggestionRejectedProps extends SuggestionProps {
  reason?: SuggestionRejectReason;
}

/**
 * `suggestion_converted` (MK-93): the outcome the suggestion led to, for example what the listing sold for.
 *
 * @since unreleased
 */
export interface SuggestionConvertedProps extends SuggestionProps {
  revenue?: { amount: string; currency: string };
}

/**
 * The attributes of a suggestion event as the edge reads them (snake_case, no text of the suggestion).
 *
 * @since unreleased
 */
export function suggestionAttrs(
  p: SuggestionProps & {
    fields?: string[];
    editDistance?: number;
    reason?: string;
    revenue?: { amount: string; currency: string };
  },
): Record<string, unknown> {
  const out: Record<string, unknown> = { suggestion_id: p.suggestionId, feature: p.feature };
  if (p.model !== undefined) out.model = p.model;
  if (p.variant !== undefined) out.variant = p.variant;
  if (p.flagKey !== undefined) out.flag_key = p.flagKey;
  if (p.itemId !== undefined) out.item_id = p.itemId;
  if (p.fields !== undefined) out.fields = p.fields;
  if (p.editDistance !== undefined) out.edit_distance = p.editDistance;
  if (p.reason !== undefined) out.reason = p.reason;
  if (p.revenue !== undefined) out.revenue = p.revenue;
  return out;
}

/**
 * `client.suggestions`: one method per suggestion event; each resolves like `track` (false when the purpose is not consented).
 *
 * @since unreleased
 */
export interface SuggestionFeedback<W, O> {
  shown(p: SuggestionProps, who?: W, opts?: O): Promise<boolean>;
  accepted(p: SuggestionProps, who?: W, opts?: O): Promise<boolean>;
  edited(p: SuggestionEditedProps, who?: W, opts?: O): Promise<boolean>;
  rejected(p: SuggestionRejectedProps, who?: W, opts?: O): Promise<boolean>;
  converted(p: SuggestionConvertedProps, who?: W, opts?: O): Promise<boolean>;
}
