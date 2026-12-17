/** The purpose vocabulary of bivrotha.common.v1.Purpose, short form. */
export const PURPOSES = [
  "personalization",
  "analytics",
  "advertising",
  "recommendations",
  "measurement",
  "research",
  "security",
  "clean_room",
] as const;

export type PurposeName = (typeof PURPOSES)[number];
/** Either form is accepted everywhere: `"analytics"` or `"PURPOSE_ANALYTICS"` (CON-1). */
export type Purpose = PurposeName | `PURPOSE_${Uppercase<PurposeName>}` | "personalisation";

const ALIASES: Record<string, PurposeName> = { personalisation: "personalization" };

/** Short form of any accepted spelling, or undefined when it is not a known purpose. */
export function purposeName(p: string): PurposeName | undefined {
  const k = p
    .trim()
    .replace(/^PURPOSE_/i, "")
    .toLowerCase();
  const name = ALIASES[k] ?? k;
  return (PURPOSES as readonly string[]).includes(name) ? (name as PurposeName) : undefined;
}

/** Wire form for the edge envelope (`PURPOSE_ANALYTICS`). Throws on an unknown purpose. */
export function purposeWire(p: string): `PURPOSE_${Uppercase<PurposeName>}` {
  const n = purposeName(p);
  if (!n) throw new TypeError(`unknown purpose "${p}"; one of ${PURPOSES.join(", ")}`);
  return `PURPOSE_${n.toUpperCase() as Uppercase<PurposeName>}`;
}
