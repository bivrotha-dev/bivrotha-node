import type { Logger } from "./index.js";

/**
 * One-time runtime warnings for deprecated symbols (DX-53). Every code is listed in
 * sdk/deprecations.json with the version it goes in and what to use instead; the policy is
 * https://bivrotha.com/docs/deprecation-policy. A symbol warns once per process.
 * BIVROTHA_SILENCE_DEPRECATIONS=1 turns the warnings off.
 */
const seen = new Set<string>();

const silenced = (): boolean => {
  try {
    return (
      (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
        ?.BIVROTHA_SILENCE_DEPRECATIONS === "1"
    );
  } catch {
    return false; // Deno without --allow-env throws on env reads
  }
};

/**
 * Warns with `message` the first time `code` is seen in this process, through `logger.warn` when a
 * logger is given (a logger without `warn` is a logger that is off: silent), else console.warn.
 */
export function warnOnce(code: string, message: string, logger?: Logger): void {
  if (seen.has(code) || silenced()) return;
  seen.add(code);
  if (logger) logger.warn?.(message);
  else console.warn(message);
}

/** `[bivrotha] BV-DEP-0006: maxRetries is deprecated since 0.4.0 and is removed in 0.6.0; use retry.maxRetries. <link>` */
export const deprecationMessage = (
  code: string,
  symbol: string,
  since: string,
  removeIn: string,
  successor: string,
): string =>
  `[bivrotha] ${code}: ${symbol} is deprecated since ${since} and is removed in ${removeIn}; use ${successor}. https://bivrotha.com/docs/deprecation-policy#${code.toLowerCase()}`;

/** Warns once that `symbol` is deprecated; the numbers are the ones of its sdk/deprecations.json entry. */
export const warnDeprecated = (
  code: string,
  symbol: string,
  since: string,
  removeIn: string,
  successor: string,
  logger?: Logger,
): void => warnOnce(code, deprecationMessage(code, symbol, since, removeIn, successor), logger);
