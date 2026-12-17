/**
 * Management API client (NODE-9): `import { Admin } from "@bivrotha/node/admin"`.
 * Typed after the operations in app/src/server/openapi/fragments (core, flags, audiences) and
 * GET /api/v1/openapi.json. Authenticate with a session token (`net login`, CI token).
 */
import { BivrothaError } from "./errors.js";
import type { Flag } from "./flags.js";

export interface AdminOptions {
  /** Default https://app.bivrotha.com. */
  baseUrl?: string;
  token: string;
  /** Sent as ?orgId (and ?org on audience routes) on every call unless overridden. */
  orgId?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export type Environment = "dev" | "staging" | "prod";
export type SharingMode = "private" | "network" | "collab";

export interface Property {
  id: string;
  orgId: string;
  environment: Environment;
  sharingMode: SharingMode;
  nicheNode?: string | null;
  [k: string]: unknown;
}
export interface ApiKey {
  id: string;
  propertyId?: string | null;
  /** Permission scopes (ingest, read, read:features, read:recommend, read:segments) and source:/tag: labels. */
  scopes: string[];
  allowedIps?: string[];
  expiresAt?: string | null;
  lastUsedAt?: string | null;
  lastUsedIp?: string | null;
  [k: string]: unknown;
}
export interface IssuedKey extends ApiKey {
  /** Shown once. */
  secret: string;
}
export interface EventSchema {
  eventName: string;
  version?: number;
  jsonSchema: Record<string, unknown>;
  defaultSharing?: "private" | "network";
  [k: string]: unknown;
}
export interface Audience {
  id: string;
  name: string;
  definition: unknown;
  [k: string]: unknown;
}
export interface CatalogItem {
  id: string;
  slot: string;
  taxonomy: Record<string, number>;
}

type Query = Record<string, string | number | undefined>;

export class Admin {
  readonly #o: AdminOptions & { baseUrl: string };

  constructor(o: AdminOptions) {
    if (!o.token) throw new Error("token required");
    this.#o = { ...o, baseUrl: (o.baseUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "") };
  }

  /** Any management route; the typed helpers below use it. Path is relative to /api/v1. */
  async request<T>(
    method: string,
    path: string,
    o: { query?: Query; body?: unknown } = {},
  ): Promise<T> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ orgId: this.#o.orgId, ...o.query })) {
      if (v !== undefined && v !== "") q.set(k, String(v));
    }
    const qs = q.toString();
    const res = await (this.#o.fetch ?? fetch)(
      `${this.#o.baseUrl}/api/v1${path}${qs ? `?${qs}` : ""}`,
      {
        method,
        headers: {
          authorization: `Bearer ${this.#o.token}`,
          accept: "application/json",
          ...(o.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
        signal: AbortSignal.timeout(this.#o.timeoutMs ?? 30_000),
      },
    );
    if (!res.ok) throw await BivrothaError.from(res);
    const text = res.status === 204 ? "" : await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  #org(orgId?: string): string {
    const id = orgId ?? this.#o.orgId;
    if (!id) throw new Error("orgId required (pass it here or in AdminOptions)");
    return id;
  }

  readonly orgs = {
    list: () => this.request<{ id: string; name: string }[]>("GET", "/orgs"),
  };

  readonly properties = {
    list: (q: { orgId?: string } = {}) =>
      this.request<Property[]>("GET", "/properties", { query: q }),
    get: (id: string) => this.request<Property>("GET", `/properties/${encodeURIComponent(id)}`),
    update: (
      id: string,
      b: { environment?: Environment; sharingMode?: SharingMode; nicheNode?: string | null },
    ) => this.request<Property>("PUT", `/properties/${encodeURIComponent(id)}`, { body: b }),
    create: (b: {
      orgId?: string;
      environment?: Environment;
      sharingMode?: SharingMode;
      nicheNode?: string;
    }) =>
      this.request<Property>("POST", "/properties", { body: { ...b, orgId: this.#org(b.orgId) } }),
    verificationChallenge: (id: string, domain: string) =>
      this.request<unknown>("GET", `/properties/${encodeURIComponent(id)}/verify`, {
        query: { domain },
      }),
    verify: (id: string, body: Record<string, unknown>) =>
      this.request<Property>("POST", `/properties/${encodeURIComponent(id)}/verify`, { body }),
  };

  readonly keys = {
    list: (q: { propertyId?: string } = {}) => this.request<ApiKey[]>("GET", "/keys", { query: q }),
    issue: (b: {
      orgId?: string;
      propertyId?: string;
      scopes?: string[];
      allowedIps?: string[];
      expiresInDays?: number;
    }) => this.request<IssuedKey>("POST", "/keys", { body: { ...b, orgId: this.#org(b.orgId) } }),
    /** Change scopes, IP allow list or labels of a key without reissuing it. */
    update: (id: string, b: { scopes?: string[]; allowedIps?: string[]; [k: string]: unknown }) =>
      this.request<ApiKey>("PATCH", `/keys/${encodeURIComponent(id)}`, { body: b }),
    /** The old key keeps working at the edge for overlapHours (default 24, 0 = revoke now). */
    rotate: (id: string, o: { overlapHours?: number } = {}) =>
      this.request<IssuedKey>("POST", `/keys/${encodeURIComponent(id)}/rotate`, { query: o }),
    /** Rotate a property's public bvp_ key; the old one keeps working for overlapHours (default 24). */
    rotatePublic: (propertyId: string, o: { overlapHours?: number } = {}) =>
      this.request<{ publicKey: string; previousKeyValidUntil?: string | null }>(
        "POST",
        `/properties/${encodeURIComponent(propertyId)}/public-key/rotate`,
        { query: o },
      ),
    revoke: (id: string) => this.request<void>("DELETE", `/keys/${encodeURIComponent(id)}`),
  };

  readonly audit = {
    /** One page of the org's audit log. action may be a prefix ending in "." (e.g. "key.").
     * For the NDJSON export with a hash-chain proof use GET /audit-export directly. */
    list: (
      q: {
        action?: string;
        actor?: string;
        target?: string;
        subject?: string;
        since?: string;
        until?: string;
        afterSeq?: number;
        limit?: number;
      } = {},
    ) => this.request<unknown>("GET", "/audit", { query: q }),
  };

  readonly schemas = {
    list: () => this.request<EventSchema[]>("GET", "/schemas"),
    get: (event: string, version?: number) =>
      this.request<EventSchema>("GET", `/schemas/${encodeURIComponent(event)}`, {
        query: { version },
      }),
    put: (b: EventSchema) => this.request<EventSchema>("PUT", "/schemas", { body: b }),
    delete: (event: string) =>
      this.request<void>("DELETE", `/schemas/${encodeURIComponent(event)}`),
  };

  readonly audiences = {
    list: () => this.request<Audience[]>("GET", "/audiences", { query: { org: this.#o.orgId } }),
    get: (id: string) =>
      this.request<Audience>("GET", `/audiences/${encodeURIComponent(id)}`, {
        query: { org: this.#o.orgId },
      }),
    create: (b: { name: string; definition: unknown; [k: string]: unknown }) =>
      this.request<Audience>("POST", "/audiences", { query: { org: this.#o.orgId }, body: b }),
    update: (id: string, b: Record<string, unknown>) =>
      this.request<Audience>("PUT", `/audiences/${encodeURIComponent(id)}`, {
        query: { org: this.#o.orgId },
        body: b,
      }),
    delete: (id: string) =>
      this.request<void>("DELETE", `/audiences/${encodeURIComponent(id)}`, {
        query: { org: this.#o.orgId },
      }),
  };

  readonly flags = {
    list: (propertyId: string) => this.request<Flag[]>("GET", "/flags", { query: { propertyId } }),
    put: (propertyId: string, flag: Flag) =>
      this.request<{ key: string }>("PUT", "/flags", { query: { propertyId }, body: flag }),
    delete: (propertyId: string, key: string) =>
      this.request<{ key: string }>("DELETE", "/flags", { query: { propertyId, key } }),
    /** Kill switch: the flag serves its default on every SDK's next refresh. */
    kill: (propertyId: string, key: string, reason: string) =>
      this.request<{ key: string; killed_at: string | null; reason: string }>(
        "POST",
        "/flags/kill",
        {
          query: { propertyId, key },
          body: { reason },
        },
      ),
  };

  /** Recommendation catalog (REC-1 shape today: id, slot, taxonomy weights). */
  readonly catalog = {
    list: (slot?: string) =>
      this.request<CatalogItem[]>("GET", "/audiences/catalog", {
        query: { org: this.#o.orgId, slot },
      }),
    /** Upserts in chunks of 1000 (the route's limit); resolves the total upserted. */
    upsert: async (items: CatalogItem[]) => {
      let upserted = 0;
      for (let i = 0; i < items.length; i += 1000) {
        const r = await this.request<{ upserted: number }>("PUT", "/audiences/catalog", {
          query: { org: this.#o.orgId },
          body: { items: items.slice(i, i + 1000) },
        });
        upserted += r.upserted;
      }
      return { upserted };
    },
  };

  /** Usage per property and event name. */
  usage(q: { propertyId?: string; days?: number } = {}) {
    return this.request<{ from: string; to: string; rows: unknown[] }>("GET", "/usage", {
      query: q,
    });
  }
}
