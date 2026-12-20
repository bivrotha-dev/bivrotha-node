/**
 * Typed values for schema fields of type `quantity` and `duration` (EV-55).
 * `track("parcel_weighed", { weight: quantity(1.2, "kg"), transit: duration(5400) })`
 */
export interface Quantity {
  value: number | string;
  unit: string;
}

/**
 * A quantity `{ value, unit }`. `value` is a finite number or a decimal string; `unit` is a
 * lower-case unit code such as kg, cm, ml, m2 or ea (the edge checks it against its list and the
 * field's dimensions, and answers type:quantity with a reason when it is not one of them).
 */
export function quantity(value: number | string, unit: string): Quantity {
  const u = unit.trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]*$/.test(u)) throw new TypeError(`quantity: "${unit}" is not a unit code`);
  if (typeof value === "number" ? !Number.isFinite(value) : !/^-?[0-9]+(\.[0-9]+)?$/.test(value))
    throw new TypeError(`quantity: "${value}" is not a number`);
  return { value, unit: u };
}

/**
 * A duration in seconds: a finite number of 0 or more. An ISO 8601 string such as "PT1H30M"
 * (days, hours, minutes and seconds) is read and returned as seconds.
 */
export function duration(v: number | string): number {
  if (typeof v === "number") {
    if (!Number.isFinite(v) || v < 0)
      throw new TypeError(`duration: "${v}" is not a number of seconds`);
    return v;
  }
  const m = /^P(?:(\d{1,9})D)?(?:T(?:(\d{1,9})H)?(?:(\d{1,9})M)?(?:(\d{1,9}(?:\.\d+)?)S)?)?$/.exec(
    v.trim(),
  );
  if (!m || v.trim() === "P" || v.trim().endsWith("T"))
    throw new TypeError(`duration: "${v}" is not an ISO 8601 duration`);
  const [, d, h, min, sec] = m.map(Number);
  return (d || 0) * 86400 + (h || 0) * 3600 + (min || 0) * 60 + (sec || 0);
}
