/**
 * The money type (EV-12): `revenue` and prices are
 * `{ amount: "<decimal string>", currency: "<ISO 4217>" }`. The edge rewrites the deprecated
 * `revenue: <number>` + `currency` form and flags anything else.
 */
export interface Money {
  amount: string;
  currency: string;
}

/** ISO 4217 currencies whose minor unit is not a hundredth. */
const ZERO = "BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF UGX VND VUV XAF XOF XPF".split(" ");
const THREE = "BHD JOD KWD OMR TND".split(" ");
const digits = (c: string) => (ZERO.includes(c) ? 0 : THREE.includes(c) ? 3 : 2);

/**
 * A money value. A number is rounded to the currency's minor unit; a string must already be a
 * decimal. Negative amounts are refunds. Throws on a bad amount or currency.
 * `track("purchase", { order_id: "o1", revenue: money(12.3, "eur") })`
 */
export function money(amount: number | string, currency: string): Money {
  const c = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) throw new TypeError(`money: "${currency}" is not an ISO 4217 code`);
  const a = typeof amount === "number" ? amount.toFixed(digits(c)) : amount.trim();
  if (!Number.isFinite(Number(a)) || !/^-?[0-9]+(\.[0-9]+)?$/.test(a))
    throw new TypeError(`money: "${amount}" is not a decimal amount`);
  return { amount: a, currency: c };
}
