/**
 * Test kit (NODE-12, DX-40): `import { createTestClient } from "@bivrotha/node/testing"`. This is a
 * subpath of `@bivrotha/node`, not a separate package.
 * An in-memory edge with one fixture per edge route, a management-API double, assertion helpers
 * (`matchers`) and a signed webhook builder.
 */

import { readFileSync } from "node:fs";
import { ADMIN_OPERATIONS, type AdminOperationId, adminOpOf } from "./admin.gen.js";
import { Admin } from "./admin.js";
import type { Flag } from "./flags.js";
import {
  type BatchOptions,
  Bivrotha,
  type ClientOptions,
  type ConsentState,
  type Envelope,
  type EventFate,
  type EventMap,
  type LookalikeResponse,
  type LookalikeScoreResponse,
  type ProfileChange,
  type Props,
  type RecommendRequest,
  type RecommendResponse,
  type Subject,
} from "./index.js";
import { type Plan, type PlanIssue, type PlanSource, toPlan, validateEvent } from "./plan.js";
import { purposeName } from "./purposes.js";
import { ROUTES } from "./routes.gen.js";
import {
  signWebhook,
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
} from "./webhook.js";
import { SAMPLE_WEBHOOKS, type WebhookEvents, type WebhookType } from "./webhooks.gen.js";

export {
  loadPlan,
  type Plan,
  type PlanField,
  type PlanIssue,
  type PlanSource,
  validateEvent,
  validateFields,
} from "./plan.js";

/**
 * A fixture is a value, or a function of the parsed request.
 * @since unreleased
 */
export type Fixture<T, Req = unknown> = T | ((req: Req) => T);

/** @since unreleased */
export type RecommendFixture = Fixture<
  Partial<Omit<RecommendResponse, "items">> & { items?: Record<string, unknown>[] },
  RecommendRequest
>;

/** @since unreleased */
export interface PreferenceHistoryEntry {
  key: string;
  value: unknown;
  previous: unknown;
  source: string;
  setAt: string;
}

/** @since unreleased */
export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

/**
 * A recorded fixture (DX-96): `bivrotha events record --subject u --out fixtures.json`, or
 * GET /api/v1/debug/fixture. Scrubbed by the server unless it was recorded with --no-scrub.
 */
export interface RecordedFixture {
  version: 1;
  recordedAt: string;
  subject: string;
  events: {
    eventName: string;
    occurredAt: string;
    eventId?: string;
    subject?: Subject;
    attributes?: Props;
  }[];
  profile: Props | null;
  flags: Flag[];
  segments: string[];
  recommendations: { slot: string; items: unknown[] }[];
}

/** Reads a recorded fixture from a file, or checks one you already parsed. */
export function loadFixture(source: string | RecordedFixture): RecordedFixture {
  const f: unknown = typeof source === "string" ? JSON.parse(readFileSync(source, "utf8")) : source;
  const o = f as Partial<RecordedFixture> | null;
  if (!o || o.version !== 1 || typeof o.recordedAt !== "string" || !Array.isArray(o.events))
    throw new Error("not a recorded fixture: version 1, recordedAt and events are required");
  return { profile: null, flags: [], segments: [], recommendations: [], ...o } as RecordedFixture;
}

/**
 * Sends the fixture's events, oldest first, with their recorded ids and times, as one batch. Pair
 * it with `edge.load(fixture)`; the client's consent still decides which purposes go out.
 */
export async function replay(
  client: Pick<Bivrotha, "batch">,
  fixture: RecordedFixture,
  opts?: BatchOptions,
): Promise<number> {
  return client.batch(
    fixture.events.map((e) => ({
      event: e.eventName,
      props: e.attributes ?? {},
      subject: e.subject ?? {},
      options: {
        ...(e.eventId ? { eventId: e.eventId } : {}),
        occurredAt: e.occurredAt,
      },
    })),
    opts,
  );
}

/**
 * One event that broke the tracking plan: its name, id and every issue (`path`, `rule`, as the
 * edge words them).
 * @since unreleased
 */
export interface PlanViolation {
  eventName: string;
  eventId?: string;
  issues: PlanIssue[];
}

/**
 * Thrown by a test client built with `plan` and `onViolation: "throw"` when code tracks an event the
 * plan does not allow, before any request is made, and by `expectNoPlanViolations`. `rule` is the
 * first issue's rule (`unknown_event`, `required`, `type:enum`, ...), `issues` lists them all with
 * their paths.
 * @since unreleased
 */
export class PlanViolationError extends Error {
  readonly eventName: string;
  readonly issues: PlanIssue[];
  readonly rule: string;
  constructor(readonly violations: PlanViolation[]) {
    super(
      violations
        .map(
          (v) =>
            `event "${v.eventName}" breaks the tracking plan: ` +
            v.issues.map((i) => `${i.path} (${i.rule})`).join(", "),
        )
        .join("; "),
    );
    this.name = "PlanViolationError";
    this.eventName = violations[0]?.eventName ?? "";
    this.issues = violations[0]?.issues ?? [];
    this.rule = this.issues[0]?.rule ?? "";
  }
}

export interface MemoryEdge {
  /** Every event envelope received, in order (events, batch, identify, traits). */
  readonly events: Envelope[];
  /** Events that broke the plan the edge was given (`plan`); always empty without one. */
  readonly violations: PlanViolation[];
  /** Every request: method, path, parsed body and headers (names lower-cased). */
  readonly requests: RecordedRequest[];
  /** Serve these from GET /v1/flags and /v1/flags/stream. */
  flags: Flag[];
  /** Serve this from GET /v1/profiles/{subject}. */
  profiles: Record<string, Props>;
  /** Segment id to member subjects. */
  segments: Record<string, string[]>;
  /**
   * POST /v1/recommend: a response (`{ items, ... }`), a function of the request, or a map of slot to
   * items (`{ home: [...] }`, what `load` fills).
   */
  recommendations: RecommendFixture | Record<string, unknown[]>;
  /** POST /v1/lookalike. */
  lookalike: Fixture<LookalikeResponse | Record<string, unknown>, Record<string, unknown>>;
  /** POST /v1/lookalike/score. */
  lookalikeScore: Fixture<
    LookalikeScoreResponse | Record<string, unknown>,
    Record<string, unknown>
  >;
  /** GET /v1/profiles/{subject}/features: subject to feature key to value. */
  features: Record<string, Props>;
  /** GET/PUT/DELETE /v1/profiles/{subject}/preferences: subject to key to value. A PUT updates it. */
  preferences: Record<string, Props>;
  /** GET /v1/profiles/{subject}/preferences/history; every PUT appends one entry per key. */
  preferenceHistory: Record<string, PreferenceHistoryEntry[]>;
  /** GET /v1/consent/{subject}; consent.set and consent.revoke mutate it (`purposes`, `denied`). */
  consent: Record<string, Partial<ConsentState>>;
  /** GET /v1/events/{id} and POST /v1/events/fates: event id to its fate. Default: stored, for ids in `events`. */
  eventFates: Record<string, EventFate>;
  /** GET/PUT /v1/groups/{group}: group id to its document. */
  groups: Record<string, Record<string, unknown>>;
  /** GET /v1/profiles/{subject}/messages. */
  messages: Record<string, Record<string, unknown>[]>;
  /** POST /v1/predictions/scores/lookup: model name to subject to score. */
  predictionScores: Record<string, Record<string, number>>;
  /** Served by GET /v1/profiles/changes (cursor paging) and streamed by /changes/stream. */
  changes: ProfileChange[];
  /** Appends a change and pushes it to every open change stream. */
  emitChange(c: ProfileChange): void;
  /** Replaces `flags` and pushes the new set to every open flag stream. */
  emitFlags(flags: Flag[]): void;
  /**
   * Serves a recorded fixture: its flags, its profile under `fixture.subject`, its audiences
   * (`segments[id]` gets the subject) and what each slot recommends. Adds to what is there.
   */
  load(fixture: RecordedFixture): MemoryEdge;
  /** Names (keys of ROUTES) of the routes this edge has a fixture for. */
  fixtureRoutes(): string[];
  /** Make the next n requests fail with this status. */
  failNext(status: number, n?: number): void;
  reset(): void;
  fetch: typeof fetch;
}

interface Req {
  method: string;
  url: URL;
  body: unknown;
  headers: Record<string, string>;
  params: Record<string, string>;
  signal: AbortSignal | undefined;
}
type Handler = (r: Req) => Response | Promise<Response>;

const now = () => new Date().toISOString();
const asObj = (b: unknown): Record<string, unknown> =>
  b && typeof b === "object" ? (b as Record<string, unknown>) : {};
const val = <T, R>(f: Fixture<T, R>, r: R): T =>
  typeof f === "function" ? (f as (x: R) => T)(r) : f;
/** `{ slot: items }` rather than a response `{ items, ... }`: no `items` key and only arrays. */
const isSlotMap = (f: unknown): f is Record<string, unknown[]> =>
  !!f && typeof f === "object" && !("items" in f) && Object.values(f).every(Array.isArray);

/** `*` matches any run of characters, as in the keys of the features read. */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const glob = (pattern: string, s: string) =>
  new RegExp(`^${esc(pattern).replace(/\\\*/g, ".*")}$`).test(s);

const sse = (event: string, id: string | number, data: unknown) =>
  `event: ${event}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`;

export function memoryEdge(o: { plan?: Plan | PlanSource } = {}): MemoryEdge {
  const plan = o.plan === undefined ? undefined : toPlan(o.plan);
  const failures: number[] = [];
  let minted = 0;
  const enc = new TextEncoder();
  /** Open streams: a push function and a closer each. */
  const streams = {
    changes: new Set<(c: Uint8Array) => void>(),
    flags: new Set<(c: Uint8Array) => void>(),
  };
  const edge: MemoryEdge = {
    events: [],
    violations: [],
    requests: [],
    flags: [],
    profiles: {},
    segments: {},
    recommendations: { items: [] },
    load(fixture) {
      const f = loadFixture(fixture);
      edge.flags = [...edge.flags.filter((x) => !f.flags.some((n) => n.key === x.key)), ...f.flags];
      if (f.profile) edge.profiles[f.subject] = f.profile;
      for (const id of f.segments) edge.segments[id] = [...(edge.segments[id] ?? []), f.subject];
      const slots = Object.fromEntries(f.recommendations.map((r) => [r.slot, r.items]));
      const prev = edge.recommendations;
      const untouched =
        typeof prev === "object" &&
        Object.keys(prev).length === 1 &&
        Array.isArray(prev.items) &&
        prev.items.length === 0;
      // a slot map stays a slot map; a response or a function keeps answering for the other slots
      edge.recommendations =
        isSlotMap(prev) || untouched
          ? { ...(isSlotMap(prev) ? prev : {}), ...slots }
          : (req) => {
              const mine = slots[req.slot ?? ""];
              return mine ? { items: mine as Record<string, unknown>[] } : val(prev, req);
            };
      return edge;
    },
    lookalike: { status: "insufficient_support" },
    lookalikeScore: { status: "insufficient_support" },
    features: {},
    preferences: {},
    preferenceHistory: {},
    consent: {},
    eventFates: {},
    groups: {},
    messages: {},
    predictionScores: {},
    changes: [],
    emitChange(c) {
      edge.changes.push(c);
      for (const push of streams.changes) push(enc.encode(sse("change", c.id, c)));
    },
    emitFlags(flags) {
      edge.flags = flags;
      for (const push of streams.flags) push(enc.encode(sse("flags", `v${++minted}`, { flags })));
    },
    fixtureRoutes: () => [],
    failNext(status, n = 1) {
      for (let i = 0; i < n; i++) failures.push(status);
    },
    reset() {
      edge.events.length = 0;
      edge.violations.length = 0;
      edge.requests.length = 0;
      failures.length = 0;
    },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      const headers = Object.fromEntries(
        [...new Headers(init?.headers).entries()].map(([k, v]) => [k.toLowerCase(), v]),
      );
      edge.requests.push({ method, path: url.pathname + url.search, body, headers });
      // like the edge: the caller's X-Request-Id is kept, else one is minted, and it is echoed
      const rid = headers["x-request-id"] ?? `mem-${++minted}`;
      const res = await answer({
        method,
        url,
        body,
        headers,
        params: {},
        signal: init?.signal ?? undefined,
      });
      res.headers.set("x-request-id", rid);
      return res;
    },
  };

  /** A server-sent-events body that stays open until the caller aborts. */
  const stream = (
    set: Set<(c: Uint8Array) => void>,
    first: string,
    signal: AbortSignal | undefined,
  ) => {
    let push: ((c: Uint8Array) => void) | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(ctl) {
        push = (c) => ctl.enqueue(c);
        set.add(push);
        if (first) ctl.enqueue(enc.encode(first));
        signal?.addEventListener("abort", () => {
          if (push) set.delete(push);
          try {
            ctl.close();
          } catch {
            // already closed
          }
        });
      },
      cancel() {
        if (push) set.delete(push);
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  /** Records the event, and with a plan the issues the edge would report for it (EV-64). */
  const receive = (e: Envelope) => {
    edge.events.push(e);
    if (!plan) return;
    const issues = validateEvent(plan, e.eventName, e.attributes ?? {});
    if (issues.length) edge.violations.push({ eventName: e.eventName, eventId: e.eventId, issues });
  };
  const store = (r: Req) => {
    if (r.body) receive(r.body as Envelope);
    return json({ accepted: 1 }, 202);
  };
  const subjectOf = (r: Req) => r.params.subject ?? "";
  const consentOf = (subject: string): ConsentState => {
    const c = edge.consent[subject];
    const purposes = (c?.purposes ?? []) as ConsentState["purposes"];
    const denied = (c?.denied ?? []) as ConsentState["denied"];
    return {
      subject,
      ids: [subject],
      found: !!c,
      purposes,
      denied,
      saleShareOptOut: null,
      answers: [],
      receipts: [],
      ...c,
    } as ConsentState;
  };
  const fateOf = (id: string): EventFate | undefined => {
    const ev = edge.events.find((e) => e.eventId === id);
    return (
      edge.eventFates[id] ?? (ev ? { id, status: "stored", eventName: ev.eventName } : undefined)
    );
  };
  const names = (list: unknown): string[] =>
    (Array.isArray(list) ? list : []).map((p) => purposeName(String(p)) ?? String(p));

  /** One handler per route of routes.gen.ts; the route-coverage test fails when one is missing. */
  const handlers: Record<string, Handler> = {
    events: (r) => {
      if (r.method === "GET") {
        const all = edge.events.map((e) => fateOf(e.eventId) as EventFate);
        return json({ events: all, nextCursor: null });
      }
      return store(r);
    },
    batch: (r) => {
      const evs = (asObj(r.body).events ?? []) as Envelope[];
      for (const e of evs) receive(e);
      return json({ accepted: evs.length }, 202);
    },
    identify: store,
    traits: store,
    groupEvent: () => json({ ok: true }),
    consentRevoke: (r) => {
      const b = asObj(r.body);
      const subject = String(b.subject ?? "");
      const cur = consentOf(subject);
      const revoked = b.purposes ? names(b.purposes) : cur.purposes;
      edge.consent[subject] = {
        ...edge.consent[subject],
        purposes: cur.purposes.filter((p) => !revoked.includes(p)),
        denied: [...new Set([...cur.denied, ...revoked])] as ConsentState["denied"],
      };
      return json({ subject, revoked, ok: true });
    },
    flags: () => json({ flags: edge.flags }),
    flagsStream: (r) =>
      stream(streams.flags, sse("flags", `v${minted}`, { flags: edge.flags }), r.signal),
    recommend: (r) => {
      const req = asObj(r.body) as RecommendRequest;
      const fx = edge.recommendations;
      const out = isSlotMap(fx) ? { items: fx[req.slot ?? ""] ?? [] } : val(fx, req);
      return json({
        recId: `rec_${++minted}`,
        catalog: req.catalog ?? "default",
        strategy: req.strategy ?? "popular",
        personalized: false,
        ...out,
        items: out.items ?? [],
      });
    },
    lookalike: (r) => json(val(edge.lookalike, asObj(r.body))),
    lookalikeScore: (r) => json(val(edge.lookalikeScore, asObj(r.body))),
    sdkConfig: () => json({ error: "not_found" }, 404),
    // usage counters are recorded with the other requests and need no answer
    flagsUsage: () => json({ ok: true }, 202),
    appChallenge: () =>
      json({
        challenge: `chal_${++minted}`,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      }),
    appTokens: () =>
      json({
        token: `bvat_test.${++minted}`,
        header: "X-Bivrotha-App-Token",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    consentSelf: () => json({}, 202),
    limits: () =>
      json({
        maxBodyBytes: 262_144,
        maxBatchEvents: 100,
        maxStringChars: 4096,
        serverBatch: { maxEvents: 1000, maxBodyBytes: 5_242_880, maxInflatedBytes: 20_971_520 },
      }),
    traitsBatch: (r) => {
      const traits = (asObj(r.body).traits ?? []) as unknown[];
      return json({ accepted: traits.length, rejected: [] }, 202);
    },
    profileWearers: (r) => json({ subject: subjectOf(r), wearers: [] }),
    profileWearer: (r) => {
      const subject = subjectOf(r);
      const id = r.params.wearer ?? "";
      return r.method === "DELETE"
        ? json({ subject, wearer: id, removed: false, wearers: [] })
        : json({ subject, wearer: { id, ...asObj(r.body) }, changed: true, wearers: [] });
    },
    recommendBatch: (r) => {
      const reqs = (asObj(r.body).requests ?? []) as unknown[];
      return json({ personalized: false, results: reqs.map(() => ({ items: [] })) });
    },
    importStatus: () =>
      json({
        queued: 0,
        oldestQueuedAt: null,
        processedLastMinute: 0,
        estimatedSecondsToDrain: 0,
      }),
    handoffIssue: () =>
      json({ token: `hand_${++minted}`, expires_at: new Date(Date.now() + 300_000).toISOString() }),
    handoffRedeem: () => json({ linked: true }),
    profile: (r) => {
      const prof = edge.profiles[subjectOf(r)];
      return json(prof ? { known: true, ...prof } : { known: false });
    },
    profileFeatures: (r) => {
      const keys = (r.url.searchParams.get("keys") ?? "*").split(",");
      const own = edge.features[subjectOf(r)] ?? {};
      return json({
        features: Object.entries(own)
          .filter(([k]) => keys.some((p) => glob(p, k)))
          .map(([key, value]) => ({ key, value, computedAt: now(), sources: [] })),
      });
    },
    profilePreferences: (r) => {
      const subject = subjectOf(r);
      const cur = edge.preferences[subject] ?? {};
      edge.preferences[subject] = cur;
      const shown = () => ({
        subject,
        preferences: Object.fromEntries(
          Object.entries(cur).map(([k, v]) => [
            k,
            { value: v, source: "stated", confidence: 1, updatedAt: now() },
          ]),
        ),
      });
      if (r.method === "PUT") {
        const b = asObj(r.body);
        const values = asObj(b.values);
        for (const [key, value] of Object.entries(values)) {
          const hist = edge.preferenceHistory[subject] ?? [];
          edge.preferenceHistory[subject] = hist;
          hist.push({
            key,
            value,
            previous: cur[key] ?? null,
            source: String(b.source ?? "stated"),
            setAt: now(),
          });
          cur[key] = value as Props[string];
        }
        return json({ ...shown(), changed: Object.keys(values).length });
      }
      if (r.method === "DELETE") {
        const cleared = Object.keys(cur).length;
        edge.preferences[subject] = {};
        return json({ subject, cleared, bySource: { stated: cleared, inferred: 0, network: 0 } });
      }
      return json(shown());
    },
    preferenceHistory: (r) => {
      const subject = subjectOf(r);
      const limit = Number(r.url.searchParams.get("limit") ?? 100);
      return json({
        subject,
        history: (edge.preferenceHistory[subject] ?? []).slice(-limit).reverse(),
      });
    },
    visitorTokens: (r) => {
      if (r.method === "DELETE") {
        return json({ subject: r.url.searchParams.get("subject") ?? "", revokedAt: now() });
      }
      const issued = Date.now();
      return json({
        token: `vt_${++minted}`,
        header: "x-bivrotha-visitor",
        issuedAt: new Date(issued).toISOString(),
        expiresAt: new Date(issued + 3600_000).toISOString(),
      });
    },
    visitorTokensRevoke: (r) =>
      json({ subject: String(asObj(r.body).subject ?? ""), revokedAt: now() }),
    profileChanges: (r) => {
      const after = Number(r.url.searchParams.get("after") ?? 0);
      const limit = Number(r.url.searchParams.get("limit") ?? 100);
      const kinds = r.url.searchParams.get("kinds")?.split(",").filter(Boolean);
      const subject = r.url.searchParams.get("subject");
      const page = edge.changes
        .filter(
          (c) =>
            c.id > after &&
            (!kinds || kinds.includes(c.kind)) &&
            (!subject || c.subject === subject),
        )
        .slice(0, limit);
      return json({ changes: page, next: String(page.at(-1)?.id ?? after) });
    },
    profileChangesStream: (r) => {
      const after = Number(r.url.searchParams.get("after") ?? 0);
      const kinds = r.url.searchParams.get("kinds")?.split(",").filter(Boolean);
      const first = edge.changes
        .filter((c) => c.id > after && (!kinds || kinds.includes(c.kind)))
        .map((c) => sse("change", c.id, c))
        .join("");
      return stream(streams.changes, first, r.signal);
    },
    alias: (r) => {
      const b = asObj(r.body);
      return json({
        profileId: `prof_${b.accountId ?? b.anonymousId ?? ""}`,
        merged: false,
        eventsMoved: 0,
      });
    },
    aliasBatch: (r) => {
      const items = (asObj(r.body).aliases ?? asObj(r.body).items ?? []) as unknown[];
      return json({ results: items.map(() => ({ merged: false, eventsMoved: 0 })) });
    },
    eventFate: (r) => {
      const id = r.params.id ?? "";
      if (id === "counts") return json({ total: edge.events.length, buckets: [] });
      const f = fateOf(id);
      if (!f) return json({ error: "not_found", message: `event ${id} not found` }, 404);
      if (r.method === "PATCH") {
        const excludeFrom = asObj(r.body).excludeFrom ?? [];
        edge.eventFates[id] = { ...f, excludeFrom } as EventFate;
        return json({ id, excludeFrom });
      }
      return json(f);
    },
    eventFates: (r) => {
      const ids = (asObj(r.body).ids ?? []) as string[];
      const events = ids.map(fateOf).filter((f): f is EventFate => !!f);
      return json({
        events,
        unknown: ids.filter((id) => !fateOf(id)),
        clientIds: {},
      });
    },
    group: (r) => {
      const id = r.params.group ?? "";
      if (r.method === "PUT") {
        const b = asObj(r.body);
        const cur = edge.groups[id] ?? { groupId: id };
        edge.groups[id] = cur;
        if (b.kind !== undefined) cur.kind = b.kind;
        if (b.traits) cur.traits = { ...asObj(cur.traits), ...asObj(b.traits) };
        if (b.members) cur.members = b.members;
        return json({ groupId: id, ok: true });
      }
      const g = edge.groups[id];
      return g
        ? json({ groupId: id, ...g })
        : json({ error: "not_found", message: `group ${id} not found` }, 404);
    },
    messages: (r) => json({ subject: subjectOf(r), messages: edge.messages[subjectOf(r)] ?? [] }),
    profileLookup: (r) => {
      const subjects = (asObj(r.body).subjects ?? []) as string[];
      return json({
        profiles: subjects.map((s) => {
          const prof = edge.profiles[s];
          return prof ? { subject: s, known: true, ...prof } : { subject: s, known: false };
        }),
      });
    },
    bulkImport: (r) => {
      const n = ((asObj(r.body).events ?? []) as unknown[]).length;
      return json(
        { accepted: n, quarantined: 0, duplicate: 0, test: 0, rejected: 0, valid: n },
        202,
      );
    },
    segmentMembership: (r) => {
      const member = !!edge.segments[r.params.segment ?? ""]?.includes(r.params.subject ?? "");
      return json({ member });
    },
    audienceMember: (r) => {
      const member = !!edge.segments[r.params.id ?? ""]?.includes(r.params.subject ?? "");
      return json({ member });
    },
    audienceMembersCheck: (r) => {
      const asked = ((asObj(r.body).subjects ?? []) as string[]).map(String);
      const members = asked
        .filter((s) => edge.segments[r.params.id ?? ""]?.includes(s))
        .map((subject) => ({ subject, enteredAt: now() }));
      return json({
        audienceId: r.params.id,
        checked: asked.length,
        members,
        denied: 0,
      });
    },
    // the kit stores no consent from a batch; it answers every row as accepted, in order
    consentBatch: (r) => {
      const rows = (asObj(r.body).rows ?? []) as unknown[];
      return json({
        accepted: rows.length,
        rejected: 0,
        rows: rows.map((_, index) => ({ index, status: "accepted" })),
      });
    },
    consentLookup: (r) =>
      json({
        results: ((asObj(r.body).subjects ?? []) as string[]).map((s) => consentOf(String(s))),
      }),
    eventDelete: (r) => {
      const dryRun = r.url.searchParams.get("dryRun") === "1";
      const at = edge.events.findIndex((e) => e.eventId === r.params.id);
      if (!dryRun && at >= 0) edge.events.splice(at, 1);
      const n = at >= 0 ? 1 : 0;
      return json({ dryRun, matched: n, deleted: dryRun ? 0 : n });
    },
    eventsDeleteMany: (r) => {
      const b = asObj(r.body);
      const dryRun = b.dryRun === true;
      const ids = new Set(Array.isArray(b.eventIds) ? b.eventIds.map(String) : []);
      const hit = (e: Envelope) =>
        ids.has(e.eventId) ||
        (typeof b.orderId === "string" && (e.attributes as Props)?.order_id === b.orderId);
      const matched = edge.events.filter(hit).length;
      if (!dryRun)
        for (let i = edge.events.length - 1; i >= 0; i--)
          if (hit(edge.events[i] as Envelope)) edge.events.splice(i, 1);
      return json({ dryRun, matched, deleted: dryRun ? 0 : matched });
    },
    refunds: (r) => {
      if (r.method !== "POST") return json({ items: [] });
      const b = asObj(r.body);
      return json(
        {
          id: `refund_${edge.requests.length}`,
          eventId: typeof b.eventId === "string" ? b.eventId : null,
          orderId: typeof b.orderId === "string" ? b.orderId : null,
          refundId: typeof b.refundId === "string" ? b.refundId : null,
          status: "applied",
          amount: typeof b.amount === "string" ? b.amount : null,
          currency: typeof b.currency === "string" ? b.currency : null,
          kind: typeof b.kind === "string" ? b.kind : "refund",
          reason: typeof b.reason === "string" ? b.reason : "",
        },
        201,
      );
    },
    refund: (r) => json({ deleted: true, refund: { id: r.params.id } }),
    catalogAvailability: (r) => {
      const b = asObj(r.body);
      return json({
        catalog: b.catalog ?? "default",
        updated: ((b.items ?? []) as unknown[]).length,
        unknown: [],
        appliedAt: now(),
      });
    },
    catalogSignals: (r) => {
      const b = asObj(r.body);
      return json({
        catalog: b.catalog ?? "default",
        stored: ((b.signals ?? []) as unknown[]).length,
        unknown: [],
      });
    },
    embedTokens: (r) => {
      const b = asObj(r.body);
      return json(
        {
          token: "bvet_test",
          header: "x-bivrotha-embed-token",
          origin: b.origin,
          group: b.group,
          slots: b.slots ?? [],
          expiresAt: new Date(Date.now() + Number(b.ttlSeconds ?? 86_400) * 1000).toISOString(),
        },
        201,
      );
    },
    profileNextQuestions: (r) =>
      json({
        subject: subjectOf(r),
        known: !!edge.profiles[subjectOf(r)],
        consent: "ok",
        questions: [],
      }),
    profileFixtures: (r) => {
      if (r.method === "PUT") {
        const b = asObj(r.body);
        const list = (Array.isArray(b.fixtures) ? b.fixtures : [b]) as { subject?: string }[];
        return json({ written: list.length, subjects: list.map((f) => String(f.subject ?? "")) });
      }
      if (r.method === "DELETE") return json({ deleted: 0 });
      return json({ fixtures: [], nextCursor: null });
    },
    profileWhyNot: (r) =>
      json({
        subject: subjectOf(r),
        key: r.url.searchParams.get("key") ?? "",
        present: false,
        reasons: [],
        checkedAt: now(),
      }),
    consent: (r) => {
      const subject = subjectOf(r);
      if (r.method === "PUT" || r.method === "POST") {
        const b = asObj(r.body);
        const cur = consentOf(subject);
        const grant = names(b.grant);
        const deny = names(b.deny);
        edge.consent[subject] = {
          ...edge.consent[subject],
          purposes: [
            ...new Set([...cur.purposes.filter((p) => !deny.includes(p)), ...grant]),
          ] as ConsentState["purposes"],
          denied: [
            ...new Set([...cur.denied.filter((p) => !grant.includes(p)), ...deny]),
          ] as ConsentState["denied"],
        };
        return json({ subject, ok: true, verified: "no" });
      }
      return json(consentOf(subject));
    },
    consentChange: (r) => json({ changeId: r.params.changeId, status: "completed", effects: [] }),
    status: () => json({ status: "ok", region: "test", version: "memory" }),
    rules: () => json({ rules: [] }),
    whoami: () => json({ keyId: "key_test", scopes: ["*"], test: true, now: now() }),
    profileContacts: (r) => json({ subject: subjectOf(r), profileId: "", contacts: [] }),
    profileContact: () => json({ removed: false }),
    predictionScoresLookup: (r) => {
      const b = asObj(r.body);
      const name = String(b.name ?? "");
      const model = edge.predictionScores[name];
      if (!model)
        return json({ error: "model_not_found", message: `no active model named ${name}` }, 404);
      return json({
        name,
        scores: ((b.subjects ?? []) as string[]).map((subject) =>
          subject in model
            ? {
                subject,
                status: "scored",
                score: model[subject],
                band: null,
                percentile: null,
                scoredAt: now(),
              }
            : {
                subject,
                status: "not_scored",
                reason: "unknown_subject",
                score: null,
                band: null,
                percentile: null,
                scoredAt: null,
              },
        ),
      });
    },
  };

  /** Routes that share their path with another one and answer one method only; tried first. */
  const ONLY: Record<string, string> = { eventDelete: "DELETE" };
  /** Routes of routes.gen.ts as matchers; a literal path is tried before a templated one. */
  const table = (Object.entries(ROUTES) as [string, string][])
    .sort(
      (a, b) =>
        a[1].split("{").length - b[1].split("{").length ||
        Number(!ONLY[a[0]]) - Number(!ONLY[b[0]]),
    )
    .map(([name, tpl]) => {
      const keys: string[] = [];
      const re = new RegExp(
        `^${esc(tpl).replace(/\\\{(\w+)\\\}/g, (_, k: string) => {
          keys.push(k);
          return "([^/]+)";
        })}$`,
      );
      return { name, re, keys };
    });

  const answer = async (r: Req): Promise<Response> => {
    const fail = failures.shift();
    if (fail) return json({ error: `http_${fail}`, message: "injected failure" }, fail);
    for (const { name, re, keys } of table) {
      const m = r.url.pathname.match(re);
      if (!m || (ONLY[name] && ONLY[name] !== r.method)) continue;
      const h = handlers[name];
      if (!h) return json({ error: "no_fixture", message: `route ${name} has no fixture` }, 501);
      const params = Object.fromEntries(
        keys.map((k, i) => [k, decodeURIComponent(m[i + 1] ?? "")]),
      );
      const res = await h({ ...r, params });
      res.headers.set("x-bivrotha-fixture", name);
      return res;
    }
    return json({ ok: true });
  };
  edge.fixtureRoutes = () => Object.keys(handlers);
  return edge;
}

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

export interface TestClient<E extends EventMap> {
  client: Bivrotha<E>;
  edge: MemoryEdge;
  /** Flushes, then the envelopes named `event` (optionally matching props). */
  tracked(event: string, props?: Props): Promise<Envelope[]>;
  /** Flushes, then throws unless `event` was sent (with props that include `props`). */
  expectTracked(event: string, props?: Props): Promise<Envelope>;
  /** Flushes, then throws if `event` was sent. */
  expectNotTracked(event: string): Promise<void>;
}

const includes = (a: Props, b: Props): boolean =>
  Object.entries(b).every(([k, v]) => JSON.stringify(a[k]) === JSON.stringify(v));

/**
 * Options of `createTestClient` beyond the client's own (EV-64).
 * @since unreleased
 */
export interface TestClientPlan {
  /**
   * The tracking plan to hold the code to: the document of `GET /api/v1/schemas/bundle`, the file
   * `bivrotha generate --api --format json-schema` saved, or a saved `GET /schemas` list. Checked
   * offline: no request is made for it.
   */
  plan?: Plan | PlanSource;
  /**
   * What an event that breaks the plan does. `throw` (the default with a plan): `track`, `batch`,
   * `identify` and `traits` reject with a PlanViolationError before anything is queued. `record`:
   * the event is sent and listed in `edge.violations`; `expectNoPlanViolations(edge)` throws.
   */
  onViolation?: "throw" | "record";
}

/** Rejects with a PlanViolationError when `props` break `plan` for `event`. */
function holdTo(plan: Plan, event: string, props: Props | undefined) {
  const issues = validateEvent(plan, event, props ?? {});
  if (issues.length) throw new PlanViolationError([{ eventName: event, issues }]);
}

/**
 * Throws a PlanViolationError naming every event the edge received that broke its plan. Passes when
 * the edge has no plan.
 * @since unreleased
 */
export function expectNoPlanViolations(edge: Pick<MemoryEdge, "violations">): void {
  if (edge.violations.length) throw new PlanViolationError([...edge.violations]);
}

/** A client wired to an in-memory edge, consented to every purpose unless `consent` says otherwise. */
export function createTestClient<E extends EventMap = EventMap>(
  all: Partial<ClientOptions> & TestClientPlan = {},
): TestClient<E> {
  const { plan, onViolation = "throw", ...o } = all;
  const compiled = plan === undefined ? undefined : toPlan(plan);
  const edge = memoryEdge(compiled ? { plan: compiled } : {});
  const client = new Bivrotha<E>({
    baseUrl: "https://edge.test",
    apiKey: "test",
    consent: ["analytics", "personalization", "advertising", "recommendations"],
    remoteConfig: false,
    sleep: async () => {},
    validate: "throw",
    ...o,
    // usage counters are telemetry: a test's request list stays what the test caused (opt in with usage: true)
    flags: { usage: false, ...o.flags },
    fetch: edge.fetch,
  });
  if (compiled && onViolation === "throw") {
    // held to the plan at the call, so the test fails where the code sends the event
    type Send = (...a: unknown[]) => Promise<unknown>;
    const hold = (
      name: "track" | "batch" | "identify" | "traits",
      check: (a: unknown[]) => void,
    ) => {
      const send = (client[name] as unknown as Send).bind(client);
      const value: Send = async (...a) => {
        check(a);
        return send(...a);
      };
      Object.defineProperty(client, name, { value, configurable: true, writable: true });
    };
    hold("track", ([event, props]) => holdTo(compiled, String(event), props as Props));
    hold("batch", ([events]) => {
      for (const e of events as { event: string; props?: Props }[])
        holdTo(compiled, e.event, e.props);
    });
    hold("identify", ([who]) => holdTo(compiled, "identify", (who as { traits?: Props }).traits));
    hold("traits", ([, props]) => holdTo(compiled, "traits", props as Props));
  }
  const tracked = async (event: string, props?: Props) => {
    await client.flush();
    return edge.events.filter(
      (e) => e.eventName === event && (!props || includes(e.attributes, props)),
    );
  };
  return {
    client,
    edge,
    tracked,
    async expectTracked(event, props) {
      const [hit] = await tracked(event, props);
      if (!hit) {
        const names = edge.events.map((e) => e.eventName).join(", ") || "none";
        throw new Error(
          `expected "${event}"${props ? ` with ${JSON.stringify(props)}` : ""} to be tracked; sent: ${names}`,
        );
      }
      return hit;
    },
    async expectNotTracked(event) {
      if ((await tracked(event)).length) throw new Error(`expected "${event}" not to be tracked`);
    },
  };
}

/**
 * One request the management double received; `operationId` is undefined for an unknown path.
 * @since unreleased
 */
export interface AdminCall {
  operationId: AdminOperationId | undefined;
  method: string;
  /** Below /api/v1, without the query. */
  path: string;
  query: Record<string, string>;
  body: unknown;
  headers: Record<string, string>;
}

type AdminOperationKey = AdminOperationId | (string & Record<never, never>);

/** @since unreleased */
export interface MemoryAdmin {
  /** A real `Admin` pointed at the double: pass it to the code under test. */
  admin: Admin;
  /** Every request, in order. */
  requests: AdminCall[];
  /**
   * Answers an operation: by operationId (`listFlags`), by `METHOD /path/{template}` (`GET /flags/{key}`)
   * or by the exact `METHOD /path`. The answer is a body (sent as 200 JSON), a function of the call
   * returning a body, or a `Response`. An operation with no answer gets 404 `no_fixture`.
   */
  on(key: AdminOperationKey, answer: (call: AdminCall) => unknown): void;
  on(key: AdminOperationKey, answer: unknown): void;
  /** Make the next n requests fail with this status. */
  failNext(status: number, n?: number): void;
}

/**
 * A management-API double: `memoryAdmin().admin` is an `Admin` whose fetch is answered in memory.
 * @since unreleased
 */
export function memoryAdmin(): MemoryAdmin {
  const requests: AdminCall[] = [];
  const answers = new Map<string, unknown>();
  const failures: number[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.pathname.replace(/^\/api\/v1/, "") || "/";
    const operationId = adminOpOf(method, path);
    const call: AdminCall = {
      operationId,
      method,
      path,
      query: Object.fromEntries(url.searchParams),
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
      headers: Object.fromEntries(
        [...new Headers(init?.headers).entries()].map(([k, v]) => [k.toLowerCase(), v]),
      ),
    };
    requests.push(call);
    const fail = failures.shift();
    if (fail) return json({ error: `http_${fail}`, message: "injected failure" }, fail);
    const template = operationId
      ? `${ADMIN_OPERATIONS[operationId][0]} ${ADMIN_OPERATIONS[operationId][1]}`
      : "";
    const key = [operationId, template, `${method} ${path}`].find((k) => k && answers.has(k));
    if (!key) {
      return json(
        { error: "no_fixture", message: `${operationId ?? `${method} ${path}`} has no fixture` },
        404,
      );
    }
    const a = answers.get(key);
    const out = typeof a === "function" ? (a as (c: AdminCall) => unknown)(call) : a;
    if (out instanceof Response) return out;
    return out === undefined ? new Response(null, { status: 204 }) : json(out);
  };
  return {
    admin: new Admin({ token: "test", baseUrl: "https://app.test", fetch: fetchImpl }),
    requests,
    on(key, answer) {
      answers.set(key, answer);
    },
    failNext(status, n = 1) {
      for (let i = 0; i < n; i++) failures.push(status);
    },
  };
}

type Result = { pass: boolean; message: () => string };
type KitLike = MemoryEdge | { client: { flush(): Promise<void> }; edge: MemoryEdge };
type Recorder = KitLike | MemoryAdmin;

/** True when every key of `want` is in `have` with an equal value, recursively (extra keys are fine). */
function subset(have: unknown, want: unknown): boolean {
  if (want === null || typeof want !== "object") return Object.is(have, want);
  if (Array.isArray(want)) {
    return Array.isArray(have) && want.every((w, i) => subset(have[i], w));
  }
  if (have === null || typeof have !== "object") return false;
  return Object.entries(want).every(([k, w]) => subset((have as Record<string, unknown>)[k], w));
}

const edgeOf = (r: KitLike): MemoryEdge => ("edge" in r ? r.edge : r);
const tplMatches = (tpl: string, path: string) =>
  new RegExp(`^${esc(tpl).replace(/\\\{\w+\\\}/g, "[^/]+")}$`).test(path);

/**
 * Assertions for `expect.extend(matchers)` in vitest or jest (`{ pass, message }` is the shape both
 * take). Types: import "@bivrotha/node/testing/vitest" or "@bivrotha/node/testing/jest".
 * @since unreleased
 */
export const matchers = {
  /** The edge (or a test kit, which is flushed first) received this event, with props that include `props`. */
  async toHaveTracked(received: KitLike, event: string, props?: Props): Promise<Result> {
    if ("client" in received) await received.client.flush();
    const edge = edgeOf(received);
    const hit = edge.events.some(
      (e) => e.eventName === event && (!props || subset(e.attributes, props)),
    );
    const sent = edge.events.map((e) => e.eventName).join(", ") || "none";
    return {
      pass: hit,
      message: () =>
        hit
          ? `expected "${event}"${props ? ` with ${JSON.stringify(props)}` : ""} not to be tracked`
          : `expected "${event}"${props ? ` with ${JSON.stringify(props)}` : ""} to be tracked; sent: ${sent}`,
    };
  },
  /**
   * A request was made. On the edge: `opOrPath` is a route name (`recommend`), `/v1/recommend` or
   * `POST /v1/profiles/{subject}/preferences`. On the Admin double: an operationId, `GET /flags/{key}`
   * or the exact `GET /flags/nav`. `bodySubset` must be contained in the request body.
   */
  toHaveCalled(received: Recorder, opOrPath: string, bodySubset?: unknown): Result {
    const calls: { name: string; method: string; path: string; body: unknown }[] =
      "admin" in received
        ? received.requests.map((c) => ({
            name: c.operationId ?? "",
            method: c.method,
            path: c.path,
            body: c.body,
          }))
        : edgeOf(received).requests.map((c) => ({
            name: "",
            method: c.method,
            path: c.path.split("?")[0] ?? c.path,
            body: c.body,
          }));
    const [first, ...rest] = opOrPath.split(" ");
    const verb = rest.length ? first?.toUpperCase() : undefined;
    const target = rest.length ? rest.join(" ") : opOrPath;
    const route = (ROUTES as Record<string, string>)[target];
    const tpl = route ?? target;
    const hit = calls.some(
      (c) =>
        (verb === undefined || c.method === verb) &&
        (c.name === target || tplMatches(tpl, c.path)) &&
        (bodySubset === undefined || subset(c.body, bodySubset)),
    );
    const seen = calls.map((c) => c.name || `${c.method} ${c.path}`).join(", ") || "none";
    return {
      pass: hit,
      message: () =>
        hit
          ? `expected no call to ${opOrPath}`
          : `expected a call to ${opOrPath}${bodySubset !== undefined ? ` with ${JSON.stringify(bodySubset)}` : ""}; made: ${seen}`,
    };
  },
  /** The edge was asked for recommendations (for this slot, when `placement` is given). */
  toHaveRecommended(received: KitLike, placement?: string): Result {
    const asked = edgeOf(received).requests.filter(
      (r) => r.method === "POST" && r.path.split("?")[0] === ROUTES.recommend,
    );
    const hit = asked.some(
      (r) =>
        placement === undefined || (r.body as { slot?: string } | undefined)?.slot === placement,
    );
    return {
      pass: hit,
      message: () =>
        hit
          ? `expected no recommend request${placement ? ` for slot "${placement}"` : ""}`
          : `expected a recommend request${placement ? ` for slot "${placement}"` : ""}; ${asked.length} recommend request(s) made`,
    };
  },
};

/**
 * The assertion types behind `matchers`, shared by the vitest and jest augmentations.
 * @since unreleased
 */
export interface BivrothaMatchers<R = unknown> {
  toHaveTracked(event: string, props?: Props): Promise<R>;
  toHaveCalled(opOrPath: string, bodySubset?: unknown): R;
  toHaveRecommended(placement?: string): R;
}

/**
 * A signed webhook as Bivrotha delivers it: `body` is the raw string to hand to `constructEvent`
 * with `headers`. `data` defaults to the generated sample of that type; `at` is a Date or unix
 * seconds (default now).
 * @since unreleased
 */
export async function webhookDelivery<T extends WebhookType>(
  type: T,
  data?: WebhookEvents[T],
  o?: { secret: string; at?: Date | number; deliveryId?: string },
): Promise<{ body: string; headers: Record<string, string> }> {
  if (!o?.secret) throw new TypeError("webhookDelivery: secret is required");
  const body = JSON.stringify(data ?? SAMPLE_WEBHOOKS[type]);
  const t =
    o.at instanceof Date
      ? Math.floor(o.at.getTime() / 1000)
      : (o.at ?? Math.floor(Date.now() / 1000));
  return {
    body,
    headers: {
      [WEBHOOK_EVENT_HEADER]: type,
      [WEBHOOK_DELIVERY_HEADER]: o.deliveryId ?? crypto.randomUUID(),
      [WEBHOOK_SIGNATURE_HEADER]: await signWebhook(o.secret, body, t),
    },
  };
}
