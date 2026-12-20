// The `keys` of a preferences read (PF-71): 1..50 preference keys, each a name or an aspect key
// (`domain.field`). Same rule as sdk/js/src/preference-keys.ts; each package ships on its own.
const PREFERENCE_KEY = /^[a-z][a-z0-9_]{0,63}(\.[a-z][a-z0-9_]{0,63})?$/;

/** The keys as a comma list without repeats. Throws a RangeError naming the problem. */
export function preferenceKeysParam(keys: readonly string[]): string {
  if (keys.length < 1 || keys.length > 50)
    throw new RangeError("preferences.get: keys takes 1..50 keys");
  const bad = keys.find((k) => !PREFERENCE_KEY.test(k));
  if (bad !== undefined)
    throw new RangeError(
      `preferences.get: ${JSON.stringify(bad)} is not a preference key (a name, or an aspect key such as commerce.favorite_brands)`,
    );
  return [...new Set(keys)].join(",");
}
