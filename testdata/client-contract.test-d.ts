// The behaviour every BivrothaClient (sdk/client-interface.ts) shares, run by the tests of
// @bivrotha/sdk, @bivrotha/react-native and @bivrotha/node. A helper module with no test of its own:
// each package's test passes in its own client. The purpose-list cases are the `clientInterface`
// section of sdk/conformance.json, read here from its fragment sdk/conformance.d/dx-p16.json.

import type { BivrothaClient } from "./client-interface";
import whole from "./conformance.d/dx-p16.json" with { type: "json" };

/** What a package written against the contract does with any client: no adapter, no cast. */
export async function exerciseClient(c: BivrothaClient): Promise<string> {
  await c.setConsent(["analytics", "personalization"]);
  await c.identify({ accountId: "acct_1" }, { plan: "pro" });
  return c.flag("checkout_v2");
}

export interface PurposeListCase {
  name: string;
  /** The list handed to `setConsent`. */
  purposes: string[];
  /** The `consentState()` entries the case pins (the other purposes may be absent). */
  expect: Record<string, "granted" | "denied" | "unknown">;
}

export const purposeListCases: PurposeListCase[] = (
  whole as unknown as { clientInterface: { cases: PurposeListCase[] } }
).clientInterface.cases;

/** The pinned entries of `state`, for `expect(pinned(state, c)).toEqual(c.expect)`. */
export function pinned(
  state: Partial<Record<string, string>>,
  c: PurposeListCase,
): Record<string, string | undefined> {
  return Object.fromEntries(Object.keys(c.expect).map((k) => [k, state[k]]));
}
