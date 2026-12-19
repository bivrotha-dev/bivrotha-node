import type { Identifier } from "./index.js";

/**
 * An identifier as the edge accepts it (MK-56): a built-in kind or one the org declared with
 * PUT /identity/kinds (`member_id`, `chat_id`...). `Identifier` in index.ts carries kind and value.
 */
export interface OrgIdentifier extends Identifier {
  /** The value was proven (login, signed link). An org-defined kind merges profiles only when it is verified and the kind allows it. */
  verified?: boolean;
  /** With kind `ext`: the declared kind the value belongs to (same as sending that kind). */
  namespace?: string;
}
