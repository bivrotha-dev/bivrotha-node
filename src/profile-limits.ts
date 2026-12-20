// Profile limits (PF-112): a person at a profile limit is told on the receipt of their next event
// as a warning `{path: "subject", rule: "profile.limit_reached:<limit>"}`; the event is still
// accepted. This reads the limits out of a receipt's warnings. The caps are in `profile` of
// `GET /v1/limits`.

/** The prefix of the rule of a profile-limit warning. */
export const PROFILE_LIMIT_RULE = "profile.limit_reached";

/** The limits of a profile a receipt's warnings say the subject is at, for example `traits_per_profile`. */
export const profileLimitsOf = (
  warnings: readonly { path?: string; rule?: string }[] | undefined,
): string[] => {
  const out = new Set<string>();
  for (const w of warnings ?? []) {
    const rule = w.rule ?? "";
    if (rule.startsWith(`${PROFILE_LIMIT_RULE}:`))
      out.add(rule.slice(PROFILE_LIMIT_RULE.length + 1));
  }
  return [...out];
};
