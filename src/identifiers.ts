// Identifier helpers (shared vectors: sdk/conformance.d/dx-sdk-helpers.json, run by every SDK). Same code as @bivrotha/sdk/helpers.
// Pure functions; hashing uses Web Crypto (global in Node 20+).

/** Lower-cased, trimmed address; for gmail.com and googlemail.com also without dots and `+tag`. null when it is not an address. */
export function normalizeEmail(raw: string): string | null {
  const s = String(raw).trim().toLowerCase();
  const at = s.indexOf("@");
  if (at < 1 || at !== s.lastIndexOf("@") || /\s/.test(s)) return null;
  let local = s.slice(0, at);
  let domain = s.slice(at + 1);
  if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) return null;
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.split("+")[0]?.replaceAll(".", "") ?? "";
    domain = "gmail.com";
    if (!local) return null;
  }
  return `${local}@${domain}`;
}

/**
 * E.164 (`+14155552671`) or null. A number without `+` or `00` needs `defaultCallingCode` (digits, e.g.
 * "44"); its one leading 0 is dropped, except for code 1.
 */
export function normalizePhone(raw: string, defaultCallingCode?: string): string | null {
  const s = String(raw).trim();
  if (!/^\+?[\d\s().-]*$/.test(s)) return null;
  let digits = s.replace(/\D/g, "");
  if (s.startsWith("+")) {
    /* digits are the full number */
  } else if (digits.startsWith("00")) digits = digits.slice(2);
  else if (defaultCallingCode && /^\d{1,3}$/.test(defaultCallingCode))
    digits = defaultCallingCode + (defaultCallingCode === "1" ? digits : digits.replace(/^0/, ""));
  else return null;
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

/** SHA-256 (lower-case hex) of the normalized email or phone, the form ad platforms match on; null when it does not normalize. */
export async function hashIdentifier(
  kind: "email" | "phone",
  raw: string,
  defaultCallingCode?: string,
): Promise<string | null> {
  const v = kind === "email" ? normalizeEmail(raw) : normalizePhone(raw, defaultCallingCode);
  if (v === null) return null;
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const SENSITIVE = /password|passwd|secret|token|ssn|cvv|cvc|cardnumber|authorization|apikey/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** A copy of event properties with sensitive keys set to "[redacted]" and email addresses in text to "[email]". */
export function scrubPii<T>(value: T): T {
  if (typeof value === "string") return value.replace(EMAIL, "[email]") as T;
  if (Array.isArray(value)) return value.map(scrubPii) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SENSITIVE.test(k.toLowerCase().replace(/[_-]/g, "")) ? "[redacted]" : scrubPii(v),
      ]),
    ) as T;
  return value;
}
