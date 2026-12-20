import type { Admin } from "./admin.js";

/**
 * The address kinds you set yourself. A push token is registered by the mobile SDK (`setPushToken`).
 *
 * @since unreleased
 */
export type AddressKind = "chat_handle";

/**
 * One address of a person. The id is never returned: `hint` is its last 4 characters.
 *
 * @since unreleased
 */
export interface Address {
  kind: AddressKind;
  /** The chat network (`telegram`, `discord`, your own name); a person has one handle per network. */
  network: string;
  hint: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * What `addresses.setAddress` takes: the person's handle on one chat network.
 *
 * @since unreleased
 */
export interface AddressInput {
  orgId?: string;
  /** Default `chat_handle`. */
  kind?: AddressKind;
  /** Lower-case letters, digits and `_`, starting with a letter, up to 32 characters. */
  network: string;
  /** The person's id on that network: a user id, a chat id or an @username (1 to 256 characters). */
  id: string;
}

const org = (orgId?: string) => ({ query: orgId ? { orgId } : {} });

/**
 * The `addresses` namespace of `Admin` (AJ-48): where a destination that messages a person directly
 * (a chat destination, or your own notification service behind `webhook.notify`) reaches them. An
 * address is not an identity key, is sealed at rest, and is released only to a destination whose
 * driver declares that it needs the kind.
 */
export function addresses(admin: Admin) {
  const at = (profileId: string) => `/profiles/${encodeURIComponent(profileId)}/addresses`;
  return {
    /** The person's addresses (the id is never returned). */
    listAddresses: async (profileId: string, orgId?: string) =>
      (await admin.request<{ items: Address[] }>("GET", at(profileId), org(orgId))).items,
    /** Sets the person's handle on one network, replacing the one they had there. 404 when the profile does not exist. */
    setAddress: (profileId: string, { orgId, kind = "chat_handle", network, id }: AddressInput) =>
      admin.request<Address>("PUT", at(profileId), { ...org(orgId), body: { kind, network, id } }),
    /** Removes the person's address on one network. 404 when they have none. */
    removeAddress: (
      profileId: string,
      network: string,
      { orgId, kind = "chat_handle" }: { orgId?: string; kind?: AddressKind } = {},
    ) =>
      admin.request<{ deleted: number }>(
        "DELETE",
        `${at(profileId)}/${encodeURIComponent(kind)}/${encodeURIComponent(network)}`,
        org(orgId),
      ),
  };
}
