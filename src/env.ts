/**
 * CLI-1: the environment variables the CLI, the MCP server and every server SDK share.
 * BIVROTHA_* wins; NET_* are the deprecated pre-rename names, still read for one release.
 */
const read = (k: string): string | undefined => {
  try {
    return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env?.[k];
  } catch {
    return undefined; // Deno without --allow-env throws on env reads
  }
};

export const ENV_NAMES = [
  "API_KEY",
  "PROPERTY_ID",
  "EDGE_URL",
  "API_URL",
  "TOKEN",
  "ORG",
  "STATUS_URL",
] as const;
export type EnvName = (typeof ENV_NAMES)[number];

/** BIVROTHA_TEST=1 (or `true`) puts every client and command in test mode (the `test` option). */
export function envTest(): boolean {
  const v = read("BIVROTHA_TEST");
  return v === "1" || v?.toLowerCase() === "true";
}

export function envDefault(name: EnvName): string | undefined {
  // An empty variable counts as unset.
  const legacy = name === "TOKEN" ? read("NET_API_TOKEN") : undefined;
  return read(`BIVROTHA_${name}`) || read(`NET_${name}`) || legacy || undefined;
}
