import type { Admin } from "./admin.js";

/** A property group (OP-102): a named label selector over the org's properties. */
export interface PropertyGroup {
  id: string;
  orgId: string;
  name: string;
  /** The label selector, e.g. `brand=acme` or `brand=acme,tier!=gold`. */
  selector: string;
  /** True when the group's properties are one identity space: its people are never merged with another group's. */
  isolateProfiles: boolean;
  /** The id of the space (the group's own id) when `isolateProfiles`, else null. */
  identitySpace: string | null;
  /** Properties whose labels match the selector now. */
  propertyCount: number;
  createdAt: string;
}

/** What `propertyGroups.create` takes. */
export interface PropertyGroupInput {
  orgId?: string;
  name: string;
  selector: string;
  /** Default false. Refused with 409 `group_has_profiles` while a member property already holds events. */
  isolateProfiles?: boolean;
}

/** What `propertyGroups.update` takes; at least one field. */
export interface PropertyGroupPatch {
  name?: string;
  selector?: string;
  isolateProfiles?: boolean;
}

/** A property of a group. */
export interface PropertyGroupMember {
  id: string;
  name: string | null;
  environment: string;
  labels: Record<string, string>;
  identitySpace: string | null;
}

const org = (orgId?: string) => ({ query: orgId ? { orgId } : {} });

/** The `propertyGroups` namespace of `Admin`. */
export function propertyGroups(admin: Admin) {
  const at = (id: string) => `/property-groups/${encodeURIComponent(id)}`;
  return {
    list: (orgId?: string) => admin.request<PropertyGroup[]>("GET", "/property-groups", org(orgId)),
    get: (id: string, orgId?: string) => admin.request<PropertyGroup>("GET", at(id), org(orgId)),
    create: ({ orgId, ...body }: PropertyGroupInput) =>
      admin.request<PropertyGroup>("POST", "/property-groups", { ...org(orgId), body }),
    /** Renames the group, moves its selector or its isolation; members follow the selector at once. */
    update: (id: string, body: PropertyGroupPatch, orgId?: string) =>
      admin.request<PropertyGroup>("PATCH", at(id), { ...org(orgId), body }),
    delete: (id: string, orgId?: string) =>
      admin.request<{ id: string; deleted: true }>("DELETE", at(id), org(orgId)),
    /** The properties whose labels match the group's selector now. */
    properties: (id: string, orgId?: string) =>
      admin.request<PropertyGroupMember[]>("GET", `${at(id)}/properties`, org(orgId)),
  };
}
