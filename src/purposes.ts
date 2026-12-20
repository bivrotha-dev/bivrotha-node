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
  "messaging",
  "ai_assist",
  "ai_improvement",
] as const;

export type PurposeName = (typeof PURPOSES)[number];
/** Aliases accepted everywhere (same set as the edge, the app and the browser SDK; C2). */
const ALIASES = {
  personalisation: "personalization",
  personalize: "personalization",
  necessary: "security",
  ads: "advertising",
  marketing: "advertising",
  recommendation: "recommendations",
  cleanroom: "clean_room",
  ai: "ai_assist",
  ai_training: "ai_improvement",
} as const satisfies Record<string, PurposeName>;

/** Names refused because they have two readings; `functional` is a CMP category name, never a purpose (CS-26). */
const AMBIGUOUS: Record<string, readonly PurposeName[]> = {
  functional: ["security", "personalization"],
};

/** The readings of a refused ambiguous name (`functional`), or undefined for any other name. */
export const ambiguousPurpose = (p: string): readonly PurposeName[] | undefined =>
  AMBIGUOUS[
    p
      .trim()
      .replace(/^PURPOSE_/i, "")
      .toLowerCase()
  ];

export type PurposeAlias = keyof typeof ALIASES;
/** Either form is accepted everywhere: `"analytics"` or `"PURPOSE_ANALYTICS"` (CON-1). */
export type Purpose = PurposeName | `PURPOSE_${Uppercase<PurposeName>}` | PurposeAlias;

/** Short form of any accepted spelling, or undefined when it is not a known purpose. */
export function purposeName(p: string): PurposeName | undefined {
  const k = p
    .trim()
    .replace(/^PURPOSE_/i, "")
    .toLowerCase()
    .replaceAll("-", "_");
  const name: string = (ALIASES as Record<string, string>)[k] ?? k;
  return (PURPOSES as readonly string[]).includes(name) ? (name as PurposeName) : undefined;
}

/** Wire form for the edge envelope (`PURPOSE_ANALYTICS`). Throws on an unknown purpose. */
export function purposeWire(p: string): `PURPOSE_${Uppercase<PurposeName>}` {
  const n = purposeName(p);
  if (!n && ambiguousPurpose(p))
    throw new TypeError(
      `purpose "${p}" is ambiguous: send security (strictly necessary, not consent-based) or personalization; map a CMP category named functional with categoryMap`,
    );
  if (!n) throw new TypeError(`unknown purpose "${p}"; one of ${PURPOSES.join(", ")}`);
  return `PURPOSE_${n.toUpperCase() as Uppercase<PurposeName>}`;
}
