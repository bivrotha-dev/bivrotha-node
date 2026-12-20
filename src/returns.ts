// The return and dispute events (MK-108, MK-50): `return_requested`, `return_resolved`,
// `dispute_opened` and `dispute_closed`. The helpers build the attributes in the one shape every SDK,
// the edge and the engine share; the standard vocabulary (GET /events/vocabulary) lists the same
// fields. They move no revenue: money still moves through `purchase` and `refund`.
type Attrs = Record<string, unknown>;

/**
 * The names of the return and dispute events.
 * @since unreleased
 */
export const RETURN_EVENTS = [
  "return_requested",
  "return_resolved",
  "dispute_opened",
  "dispute_closed",
] as const;

/** @since unreleased */
export const RETURN_REASONS = [
  "did_not_fit",
  "not_as_described",
  "damaged",
  "wrong_item",
  "not_authentic",
  "changed_mind",
  "late",
  "other",
] as const;
/** @since unreleased */
export type ReturnReason = (typeof RETURN_REASONS)[number];
/** What a buyer can name on `return_requested`: the reasons of a request, a subset of the above. */
const REQUEST_REASONS = [
  "not_as_described",
  "damaged",
  "wrong_item",
  "changed_mind",
  "late",
  "other",
] as const;
const OUTCOMES = [
  "refunded",
  "partial_refund",
  "store_credit",
  "replaced",
  "rejected",
  "withdrawn",
] as const;
const FITS = ["too_small", "too_large"] as const;
const DISPUTE_KINDS = ["inr", "inad", "chargeback", "other"] as const;
const FAVOURS = ["buyer", "seller", "split"] as const;
const ROLES = ["buyer", "seller"] as const;
const ID_MAX = 256;

/** @since unreleased */
export type ReturnOutcome = (typeof OUTCOMES)[number];
/** @since unreleased */
export type DisputeKind = (typeof DISPUTE_KINDS)[number];

/** @since unreleased */
export interface ReturnRequestedInput {
  itemId?: string;
  returnId?: string;
  reason?: (typeof REQUEST_REASONS)[number];
}

/** @since unreleased */
export interface ReturnedLine {
  itemId: string;
  /** Overrides the reason of the event for this line. */
  reason?: ReturnReason;
  fit?: (typeof FITS)[number];
  /** The size the line carried, as the shop wrote it. */
  size?: string;
}

/** @since unreleased */
export interface ReturnResolvedInput {
  returnId?: string;
  reason?: ReturnReason;
  fit?: (typeof FITS)[number];
  /** The returned lines; left out, the whole order is returned. */
  items?: ReturnedLine[];
  /** What went back to the buyer (not revenue: send the refund for that). */
  amount?: { amount: string; currency: string };
}

/** @since unreleased */
export interface DisputeInput {
  disputeId?: string;
  /** Which side the subject is; the buyer when left out. */
  role?: (typeof ROLES)[number];
}

function id(what: string, v: unknown): string {
  if (typeof v !== "string" || v.trim() === "" || v.length > ID_MAX)
    throw new TypeError(`${what} is 1 to ${ID_MAX} characters`);
  return v;
}

function one<T extends string>(what: string, list: readonly T[], v: unknown): T {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v))
    throw new TypeError(`${what} is one of ${list.join(", ")}`);
  return v as T;
}

/**
 * The attributes of a `return_requested` event. Throws a TypeError on a bad order id or reason.
 * @since unreleased
 */
export function returnRequestedAttrs(orderId: string, input: ReturnRequestedInput = {}): Attrs {
  const a: Attrs = { order_id: id("returnRequested: orderId", orderId) };
  if (input.itemId !== undefined) a.item_id = id("returnRequested: itemId", input.itemId);
  if (input.returnId !== undefined) a.return_id = id("returnRequested: returnId", input.returnId);
  if (input.reason !== undefined)
    a.reason = one("returnRequested: reason", REQUEST_REASONS, input.reason);
  return a;
}

/**
 * The attributes of a `return_resolved` event. Throws a TypeError on a bad id, outcome, reason or fit.
 * @since unreleased
 */
export function returnResolvedAttrs(
  orderId: string,
  outcome: ReturnOutcome,
  input: ReturnResolvedInput = {},
): Attrs {
  const a: Attrs = {
    order_id: id("returnResolved: orderId", orderId),
    outcome: one("returnResolved: outcome", OUTCOMES, outcome),
  };
  if (input.returnId !== undefined) a.return_id = id("returnResolved: returnId", input.returnId);
  if (input.reason !== undefined)
    a.reason = one("returnResolved: reason", RETURN_REASONS, input.reason);
  if (input.fit !== undefined) a.fit = one("returnResolved: fit", FITS, input.fit);
  if (input.items?.length)
    a.items = input.items.map((l) => {
      const line: Attrs = { item_id: id("returnResolved: items[].itemId", l.itemId) };
      if (l.reason !== undefined)
        line.reason = one("returnResolved: items[].reason", RETURN_REASONS, l.reason);
      if (l.fit !== undefined) line.fit = one("returnResolved: items[].fit", FITS, l.fit);
      if (l.size !== undefined) line.size = l.size;
      return line;
    });
  if (input.amount) a.amount = input.amount;
  return a;
}

/**
 * The attributes of a `dispute_opened` event. Throws a TypeError on a bad id, kind or role.
 * @since unreleased
 */
export function disputeOpenedAttrs(
  orderId: string,
  kind: DisputeKind,
  input: DisputeInput = {},
): Attrs {
  const a: Attrs = {
    order_id: id("disputeOpened: orderId", orderId),
    kind: one("disputeOpened: kind", DISPUTE_KINDS, kind),
  };
  if (input.disputeId !== undefined) a.dispute_id = id("disputeOpened: disputeId", input.disputeId);
  if (input.role !== undefined) a.role = one("disputeOpened: role", ROLES, input.role);
  return a;
}

/**
 * The attributes of a `dispute_closed` event. Throws a TypeError on a bad id, side or role.
 * @since unreleased
 */
export function disputeClosedAttrs(
  orderId: string,
  inFavourOf: (typeof FAVOURS)[number],
  input: DisputeInput = {},
): Attrs {
  const a: Attrs = {
    order_id: id("disputeClosed: orderId", orderId),
    in_favour_of: one("disputeClosed: inFavourOf", FAVOURS, inFavourOf),
  };
  if (input.disputeId !== undefined) a.dispute_id = id("disputeClosed: disputeId", input.disputeId);
  if (input.role !== undefined) a.role = one("disputeClosed: role", ROLES, input.role);
  return a;
}
