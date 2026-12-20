// The `refund` event (EV-105, EV-106): money that went back to the buyer for an order. The helper
// builds its attributes in the one shape the edge, the engine and the revenue report share, so a
// refund sent from any SDK reads the same: `refund_of` names the order, `amount` is positive (the edge
// stores it as a negative `revenue`), and with no amount everything the purchase has left is refunded.
type Attrs = Record<string, unknown>;

export const REFUND_KINDS = ["refund", "cancellation", "return", "chargeback"] as const;
export type RefundKind = (typeof REFUND_KINDS)[number];

/** A positive money value: `{ amount: "5.00", currency: "EUR" }`. */
export interface RefundMoney {
  amount: string | number;
  currency: string;
}

/** One line of a refund: the item, how many of it, what was worth. */
export interface RefundItem {
  item_id: string;
  quantity?: number;
  amount?: RefundMoney;
}

export interface RefundInput {
  /** The order id of the purchase this refund reverses (1 to 256 characters). */
  orderId: string;
  /** What went back, positive. Leave out to refund everything the purchase has left. */
  amount?: RefundMoney;
  reason?: string;
  /** What it was: `refund` (default), `cancellation` (stopped before it shipped), `return` or `chargeback`. */
  kind?: RefundKind;
  /** The lines the refund covers (at most 100). */
  items?: RefundItem[];
}

const money = (m: RefundMoney, what: string) => {
  const currency = String(m.currency ?? "")
    .trim()
    .toUpperCase();
  const amount = typeof m.amount === "number" ? String(m.amount) : String(m.amount ?? "").trim();
  if (!/^[A-Z]{3}$/.test(currency))
    throw new TypeError(`refund: ${what} currency "${m.currency}" is not an ISO 4217 code`);
  if (!/^[0-9]+(\.[0-9]+)?$/.test(amount) || Number(amount) <= 0)
    throw new TypeError(`refund: ${what} "${m.amount}" is not a positive decimal amount`);
  return { amount, currency };
};

/** The attributes of a `refund` event; throws a TypeError on a bad order id, kind, amount or line. */
export function refundAttrs(r: RefundInput): Attrs {
  if (typeof r.orderId !== "string" || r.orderId === "" || r.orderId.length > 256)
    throw new TypeError("refund: orderId is 1 to 256 characters");
  if (r.kind !== undefined && !REFUND_KINDS.includes(r.kind))
    throw new TypeError(`refund: kind is one of ${REFUND_KINDS.join(", ")}`);
  if (r.items !== undefined && r.items.length > 100)
    throw new TypeError("refund: at most 100 items");
  const a: Attrs = { refund_of: r.orderId };
  if (r.amount) a.amount = money(r.amount, "amount");
  if (r.reason) a.reason = r.reason;
  if (r.kind) a.kind = r.kind;
  if (r.items?.length)
    a.items = r.items.map((i) => {
      if (!i.item_id) throw new TypeError("refund: every item needs an item_id");
      return {
        item_id: i.item_id,
        ...(i.quantity !== undefined ? { quantity: i.quantity } : {}),
        ...(i.amount ? { amount: money(i.amount, `item ${i.item_id} amount`) } : {}),
      };
    });
  return a;
}
