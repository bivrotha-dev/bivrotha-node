import { MINOR_UNITS } from "./currencies.generated.js";

/**
 * The money type (EV-12): `revenue` and prices are
 * `{ amount: "<decimal string>", currency: "<ISO 4217>" }`. The edge rewrites the deprecated
 * `revenue: <number>` + `currency` form and flags anything else.
 */
export interface Money {
  amount: string;
  currency: string;
}

/**
 * Rounds the decimal string `amount` half to even at `digits` decimals and writes exactly that many
 * (no floating point: "1.005" is "1.00", "2.675" is "2.68", "2.5" is "2" at 0 decimals). EV-53.
 */
export function roundHalfEven(amount: string, digits: number): string {
  const neg = amount.startsWith("-");
  const [whole = "0", frac = ""] = (neg ? amount.slice(1) : amount).split(".");
  let n = BigInt(whole + frac.slice(0, digits).padEnd(digits, "0"));
  const rest = frac.slice(digits);
  if (rest) {
    const first = Number(rest[0]);
    if (first > 5 || (first === 5 && (/[1-9]/.test(rest.slice(1)) || n % 2n === 1n))) n += 1n;
  }
  const s = n.toString().padStart(digits + 1, "0");
  const out = digits ? `${s.slice(0, -digits)}.${s.slice(-digits)}` : s;
  return neg && n !== 0n ? `-${out}` : out;
}

/** The shortest decimal string of a number, never in exponent form. */
function decimalOf(n: number): string {
  if (!Number.isFinite(n)) throw new TypeError(`money: "${n}" is not a decimal amount`);
  const s = String(n);
  if (!/e/i.test(s)) return s;
  return n.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });
}

/**
 * A money value. A number or a decimal string is rounded half to even to the currency's minor unit
 * on its decimal string; a negative amount is allowed (a refund). Throws on a bad amount, or on a
 * currency that is not three letters; a three-letter code that is not ISO 4217 is accepted (the
 * edge keeps the value and warns).
 * `track("purchase", { order_id: "o1", revenue: money(12.3, "eur") })`
 */
export function money(amount: number | string, currency: string): Money {
  const c = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) throw new TypeError(`money: "${currency}" is not an ISO 4217 code`);
  const a = typeof amount === "number" ? decimalOf(amount) : amount.trim();
  if (!/^-?[0-9]+(\.[0-9]+)?$/.test(a))
    throw new TypeError(`money: "${amount}" is not a decimal amount`);
  return { amount: roundHalfEven(a, MINOR_UNITS[c] ?? 2), currency: c };
}

/**
 * A value in a unit that is not an ISO 4217 currency (EV-54): points, credits, tokens.
 * @since unreleased
 */
export interface Units {
  amount: string;
  unit: string;
}

/**
 * A units value, `{ amount: "<decimal string>", unit: "<CODE>" }`. The amount is not rounded here:
 * the edge rounds half to even to the decimals the org registered for the unit
 * (`PUT /events/units`) and warns `money_rounded`; an unregistered code is kept and warned
 * `units:unregistered`. A unit is never converted to a currency. Throws on a bad amount or code.
 * `track("purchase", { order_id: "o1", gmv: units(12.1234567, "usdc") })`
 * @since unreleased
 */
export function units(amount: number | string, unit: string): Units {
  const u = unit.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,11}$/.test(u)) throw new TypeError(`units: "${unit}" is not a unit code`);
  const a = typeof amount === "number" ? decimalOf(amount) : amount.trim();
  if (!/^-?[0-9]+(\.[0-9]+)?$/.test(a))
    throw new TypeError(`units: "${amount}" is not a decimal amount`);
  return { amount: a, unit: u };
}
