/**
 * Signal keys (RC-60). viewed_together, bought_together and the co-visit part of for_you count what
 * people did per item, per `productKey` and per cluster (same brand and category), so an item that
 * sold or was deleted still ranks the items of its product. A recommend answer says which level an
 * item came from: `reason.level`, and `signalLevel` for the first item.
 */

/** The level of the signal behind a recommendation: the item itself, its productKey, or its cluster. */
export type SignalLevel = "item" | "product" | "cluster" | "group";

/** The levels, nearest first. `group`: the anchor is known only from the `group_id` its events named. */
export const SIGNAL_LEVELS: readonly SignalLevel[] = ["item", "product", "cluster", "group"];

/** An item write that carries a product key (a GTIN, an MPN or a style code, 1 to 256 characters). */
export interface ProductKeyed {
  /** Items that share it are the same product; also read from the feed columns `product_key`, `gtin`, `mpn`, `style_code` and `item_group_id`. */
  productKey?: string;
}

/** What `feedbackLevel` reads of a recommend answer. */
export interface LeveledAnswer {
  signalLevel?: SignalLevel;
  items?: { id?: string; itemId?: string; reason?: { level?: SignalLevel } }[];
}

/** Whether a value is one of the levels. */
export const isSignalLevel = (v: unknown): v is SignalLevel =>
  typeof v === "string" && (SIGNAL_LEVELS as readonly string[]).includes(v);

/**
 * The `level` attribute to send with `recommendation_shown` (no item: the answer's `signalLevel`)
 * or `recommendation_clicked` and `recommendation_converted` (the item's own `reason.level`), so the
 * model cards report the three levels apart. undefined when the answer has none: leave it out.
 */
export function feedbackLevel(answer: LeveledAnswer, itemId?: string): SignalLevel | undefined {
  const level =
    itemId === undefined
      ? answer.signalLevel
      : answer.items?.find((i) => (i.itemId ?? i.id) === itemId)?.reason?.level;
  return isSignalLevel(level) ? level : undefined;
}
