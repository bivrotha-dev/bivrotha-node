// The comparison of what a client did with what a conformance case expects. Pure functions, no
// runtime APIs: the runner calls them with the requests its mock edge recorded, and the Node and
// browser SDK tests call them with the requests of their own fake fetch, so there is one
// implementation of "this case passed".

/** One request the edge saw. Header names are lower case. */
export interface Recorded {
  method: string;
  /** Path without the query. */
  path: string;
  /** Query string with its `?`, or "". */
  search: string;
  headers: Record<string, string>;
  /** Parsed JSON body; null when there was none or it was not JSON. */
  body: unknown;
  /** The status the edge answered; 0 when the connection was dropped. */
  status: number;
}

/** Event ids are UUIDv7. */
export const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Same rule as Jest's toMatchObject: every expected key matches; arrays match element by element. */
export function subset(actual: unknown, expected: unknown): boolean {
  if (isObj(expected)) {
    if (!isObj(actual)) return false;
    return Object.entries(expected).every(([k, v]) => subset(actual[k], v));
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((v, i) => subset(actual[i], v))
    );
  }
  return actual === expected;
}

/** Deep equality for JSON values. */
export function same(a: unknown, b: unknown): boolean {
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => k in b && same(a[k], b[k]));
  }
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => same(v, b[i]));
  return a === b;
}

const show = (v: unknown): string => JSON.stringify(v);

/** Fields of a batch's `defaults` merged one level deep into each event (EV-20); the rest are whole values. */
const MERGED_DEFAULTS = ["context", "subject", "provenance"];

/** The events exactly as sent: a batch carries `events`, a single send is the event itself. */
export function wireEventsOf(r: Recorded): Record<string, unknown>[] {
  if (!isObj(r.body)) return [];
  if (Array.isArray(r.body.events)) return r.body.events.filter(isObj);
  return typeof r.body.eventName === "string" ? [r.body] : [];
}

/** The events of a request body in the long form: the batch's `defaults` fill what an event omits (as the edge does). */
export function eventsOf(r: Recorded): Record<string, unknown>[] {
  const evs = wireEventsOf(r);
  const d = isObj(r.body) && isObj(r.body.defaults) ? r.body.defaults : undefined;
  if (!d) return evs;
  return evs.map((e) => {
    const out = { ...e };
    for (const [k, v] of Object.entries(d)) {
      if (k === "sentAt") continue;
      if (MERGED_DEFAULTS.includes(k) && isObj(v)) out[k] = { ...v, ...(isObj(e[k]) ? e[k] : {}) };
      else if (!(k in e)) out[k] = v;
    }
    return out;
  });
}

/** The client clock of a batch: top-level `sentAt`, or the one in `defaults` (EV-20). */
const sentAtOf = (r: Recorded): unknown =>
  isObj(r.body)
    ? (r.body.sentAt ?? (isObj(r.body.defaults) ? r.body.defaults.sentAt : undefined))
    : undefined;

const accepted = (r: Recorded) => r.status >= 200 && r.status < 300;
/** Requests that send data; the runner's GETs (remote config, flags) and preflights are not counted. */
export const sends = (rs: Recorded[]): Recorded[] =>
  rs.filter((r) => r.method !== "GET" && r.method !== "OPTIONS" && r.method !== "HEAD");

/** One line per request, for failure messages. */
export function describeRequests(rs: Recorded[]): string {
  if (!rs.length) return "no requests were recorded";
  return rs
    .map(
      (r, i) =>
        `  ${i + 1}. ${r.method} ${r.path}${r.search} -> ${r.status || "dropped"} ${show(r.body)}`,
    )
    .join("\n");
}

/** Regular expressions the `provenance.sdk` and `provenance.sdkVersion` of every accepted event match. */
export interface ProvenanceExpect {
  sdk: string;
  sdkVersion: string;
}

/** Events the SDK builds itself (`$` events, consent.revoke) are not held to the provenance rule. */
const sdkBuilt = (e: Record<string, unknown>) =>
  !String(e.eventName).startsWith("$") && e.eventName !== "consent.revoke";

/** Problems with the provenance of the events in `requests`; at least one event must be there. */
export function provenanceProblems(requests: Recorded[], want: ProvenanceExpect): string[] {
  const events = requests.flatMap(eventsOf).filter(sdkBuilt);
  if (!events.length)
    return ["expected accepted events to check their provenance, the edge saw none"];
  const out: string[] = [];
  for (const e of events) {
    const p = isObj(e.provenance) ? e.provenance : {};
    if (!new RegExp(want.sdk).test(String(p.sdk ?? "")))
      out.push(
        `provenance.sdk of ${show(e.eventName)} is ${show(p.sdk ?? null)}, expected ${want.sdk}`,
      );
    if (!new RegExp(want.sdkVersion).test(String(p.sdkVersion ?? "")))
      out.push(
        `provenance.sdkVersion of ${show(e.eventName)} is ${show(p.sdkVersion ?? null)}, expected ${want.sdkVersion}`,
      );
  }
  return out;
}

/** A case of the `server` section: calls on a client, answers the edge gives, what must reach it. */
export interface ServerCase {
  name: string;
  consent: string[] | null;
  responses: number[];
  calls: ServerCall[];
  requests: number;
  live?: boolean;
  path?: string;
  uuidv7?: boolean;
  body?: Record<string, unknown>;
  sameIdempotencyKey?: boolean;
  errorStatus?: number;
  batchEvents?: string[];
  provenance?: ProvenanceExpect;
}

export type ServerCall =
  | {
      op: "track";
      event: string;
      props: Record<string, unknown>;
      subject: Record<string, string>;
      purpose: string;
    }
  | { op: "batch"; events: { event: string; purpose: string }[] }
  | { op: "identify"; accountId: string; contact: { email?: string; phone?: string } };

/** What happened while a server case ran. */
export interface ServerOutcome {
  requests: Recorded[];
  /** The errors the client reported, in order. */
  errors: { status?: number | undefined; message?: string | undefined }[];
}

/** Problems with a server case's outcome; empty when it passed. */
export function checkServerCase(c: ServerCase, o: ServerOutcome): string[] {
  const out: string[] = [];
  const seen = sends(o.requests);
  const first = seen[0];
  if (seen.length !== c.requests)
    out.push(`expected ${c.requests} request(s) to the edge, saw ${seen.length}`);
  if (c.path !== undefined && first?.path !== c.path)
    out.push(
      `expected the first request to go to ${c.path}, it went to ${first?.path ?? "nowhere"}`,
    );
  if (c.uuidv7) {
    const id = isObj(first?.body) ? String(first.body.eventId) : "";
    if (!UUID_V7.test(id)) out.push(`expected a UUIDv7 eventId, got ${show(id)}`);
  }
  if (c.body && !subset(first?.body, c.body))
    out.push(
      `expected the first request body to contain ${show(c.body)}, got ${show(first?.body)}`,
    );
  if (c.sameIdempotencyKey) {
    const keys = seen.map((r) => r.headers["idempotency-key"]);
    if (!keys[0]) out.push("expected an Idempotency-Key header on the first request");
    else if (new Set(keys).size !== 1)
      out.push(`expected the same Idempotency-Key on every attempt, saw ${show(keys)}`);
  }
  if (c.errorStatus !== undefined && o.errors[0]?.status !== c.errorStatus)
    out.push(
      `expected the client to report an error with status ${c.errorStatus}, got ${show(o.errors[0]?.status ?? null)}`,
    );
  if (c.batchEvents) {
    const names = first ? eventsOf(first).map((e) => e.eventName) : [];
    if (!same(names, c.batchEvents))
      out.push(`expected the batch to hold ${show(c.batchEvents)}, it held ${show(names)}`);
  }
  if (c.provenance) out.push(...provenanceProblems(seen.filter(accepted), c.provenance));
  if (out.length) out.push(`requests the edge saw:\n${describeRequests(o.requests)}`);
  return out;
}

export type Step =
  | {
      do: "track";
      name?: string;
      times?: number;
      options?: { groupId?: string };
      actor?: Record<string, unknown>;
    }
  | { do: "consent"; state: string }
  | { do: "flush" }
  | { do: "restart" }
  | { do: "storage" }
  | { do: "net"; state: "ok" | "offline" | "503" }
  | { do: "advance"; ms: number };

export interface StepExpect {
  /** Event names of each batch the edge accepted, in order. */
  sent?: string[][];
  /** Number of events in each accepted batch. */
  sentCounts?: number[];
  /** `groupId` of each accepted event (a `$` event not counted), in order. */
  sentGroupIds?: string[];
  /** Event name -> the `actor` the accepted event carried (null = none). */
  actors?: Record<string, Record<string, unknown> | null>;
  /** Every accepted batch carries a batch-level `sentAt` (RFC 3339). */
  batchSentAt?: boolean;
  /** Every accepted event's batch was sent at least this many ms after the event happened. */
  sentAfterOccurredMs?: number;
  /** EV-20: the first accepted batch body has these keys in `defaults`, and its events omit these keys. */
  wire?: { defaults?: string[]; eventsOmit?: string[] };
  /** Path (with `?query` when it names one) of the first accepted request. */
  path?: string;
  storageEmpty?: boolean;
  queueEmpty?: boolean;
  /** `kind` of each error the client reported, in order. */
  errors?: string[];
  /** Value of the X-Bivrotha-App header on every request; null = absent. */
  header?: string | null;
  /** Every accepted event's provenance.sdk and provenance.sdkVersion match these expressions. */
  provenance?: ProvenanceExpect;
}

/** A case of the `browser`, `mobile` or `appId` section. */
export interface StepCase {
  name: string;
  requires?: string[];
  sdks?: string[];
  appId?: string | null;
  /** Extra client options, for example `groupId`. */
  init?: { groupId?: string };
  steps: Step[];
  expect: StepExpect;
}

/** What happened while a step case ran. `undefined` = the client did not report it. */
export interface StepOutcome {
  requests: Recorded[];
  storageEmpty?: boolean | undefined;
  queueEmpty?: boolean | undefined;
  errors?: string[] | undefined;
}

/** What every accepted event must look like (`mobile.invariants` of the fixture). */
export interface Invariants {
  eventId: string;
  /** null since EV-56: an event leaves the field off unless the app pins a major. */
  schemaVersion: number | null;
}

const batchNames = (r: Recorded) =>
  eventsOf(r)
    .map((e) => String(e.eventName))
    .filter((n) => !n.startsWith("$"));

/** Problems with a step case's outcome; empty when it passed. */
export function checkStepCase(c: StepCase, o: StepOutcome, inv?: Invariants): string[] {
  const out: string[] = [];
  const e = c.expect;
  const ok = sends(o.requests).filter(accepted);
  if (e.sent) {
    const got = ok.map(batchNames).filter((b) => b.length);
    if (!same(got, e.sent))
      out.push(`expected the edge to accept ${show(e.sent)}, it accepted ${show(got)}`);
  }
  if (e.sentCounts) {
    const got = ok.map((r) => eventsOf(r).length);
    if (!same(got, e.sentCounts))
      out.push(`expected batches of ${show(e.sentCounts)} events, saw ${show(got)}`);
  }
  if (e.sentGroupIds) {
    const got = ok.flatMap((r) =>
      eventsOf(r)
        .filter((x) => !String(x.eventName).startsWith("$"))
        .map((x) => x.groupId),
    );
    if (!same(got, e.sentGroupIds))
      out.push(`expected groupIds ${show(e.sentGroupIds)}, saw ${show(got as never)}`);
  }
  for (const [name, actor] of Object.entries(e.actors ?? {})) {
    const ev = ok.flatMap(eventsOf).find((x) => x.eventName === name);
    if (!same(ev?.actor ?? null, actor))
      out.push(`expected ${name} to carry actor ${show(actor)}, saw ${show(ev?.actor ?? null)}`);
  }
  if (e.batchSentAt) {
    if (!ok.length) out.push("expected an accepted batch with a sentAt, the edge accepted none");
    for (const r of ok)
      if (!isObj(r.body) || Number.isNaN(Date.parse(String(sentAtOf(r)))))
        out.push(`expected a batch-level sentAt on ${r.method} ${r.path}`);
  }
  if (e.sentAfterOccurredMs !== undefined) {
    if (!ok.length) out.push("expected an accepted batch, the edge accepted none");
    for (const r of ok)
      for (const x of eventsOf(r)) {
        const lag = isObj(r.body)
          ? Date.parse(String(sentAtOf(r))) - Date.parse(String(x.occurredAt))
          : Number.NaN;
        if (!(lag >= e.sentAfterOccurredMs))
          out.push(
            `expected ${x.eventName} sent at least ${e.sentAfterOccurredMs} ms after it happened, lag ${lag}`,
          );
      }
  }
  if (e.wire) {
    const r = ok[0];
    const body = r && isObj(r.body) ? r.body : undefined;
    const defaults = body && isObj(body.defaults) ? body.defaults : {};
    for (const k of e.wire.defaults ?? [])
      if (!(k in defaults))
        out.push(
          `expected the batch body to carry ${k} in defaults, saw ${show(Object.keys(defaults))}`,
        );
    for (const k of e.wire.eventsOmit ?? [])
      for (const x of r ? wireEventsOf(r) : [])
        if (k in x) out.push(`expected ${String(x.eventName)} to leave ${k} to the batch defaults`);
  }
  if (e.path !== undefined) {
    const r = ok[0];
    const got = r ? (e.path.includes("?") ? `${r.path}${r.search}` : r.path) : undefined;
    if (got !== e.path)
      out.push(`expected the first accepted request at ${e.path}, got ${show(got ?? null)}`);
  }
  const reported = (what: string, want: unknown, got: unknown) => {
    if (got === undefined)
      out.push(`expected ${what} ${show(want)} but the driver did not report it`);
    else if (!same(got, want)) out.push(`expected ${what} ${show(want)}, got ${show(got)}`);
  };
  if (e.storageEmpty !== undefined) reported("storageEmpty", e.storageEmpty, o.storageEmpty);
  if (e.queueEmpty !== undefined) reported("queueEmpty", e.queueEmpty, o.queueEmpty);
  if (e.errors !== undefined) reported("errors", e.errors, o.errors);
  if (e.header !== undefined)
    for (const r of sends(o.requests)) {
      const h = r.headers["x-bivrotha-app"] ?? null;
      if (h !== e.header)
        out.push(
          `expected X-Bivrotha-App ${show(e.header)} on ${r.method} ${r.path}, got ${show(h)}`,
        );
    }
  if (e.provenance) out.push(...provenanceProblems(ok, e.provenance));
  if (inv)
    for (const r of ok)
      for (const ev of eventsOf(r)) {
        if (String(ev.eventName).startsWith("$") || ev.eventName === "consent.revoke") continue;
        if (!new RegExp(inv.eventId).test(String(ev.eventId)))
          out.push(`eventId ${show(ev.eventId)} of ${show(ev.eventName)} is not a UUIDv7`);
        if ((ev.schemaVersion ?? null) !== inv.schemaVersion)
          out.push(
            `schemaVersion of ${show(ev.eventName)} is ${show(ev.schemaVersion)}, expected ${inv.schemaVersion}`,
          );
      }
  if (out.length) out.push(`requests the edge saw:\n${describeRequests(o.requests)}`);
  return out;
}

const kindOf = (v: unknown): string =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v;

/**
 * Shape of an event against the golden envelope (proto/testdata/envelope.json): the identity fields
 * are there and every field the golden file also has is of the same JSON type. Extra fields are
 * allowed; the edge, not the SDK, owns the rest of the envelope.
 */
export function envelopeProblems(event: Record<string, unknown>, golden: unknown): string[] {
  const out: string[] = [];
  for (const k of ["eventId", "eventName"]) // schemaVersion is optional since EV-56
    if (event[k] === undefined) out.push(`the event has no ${k}`);
  if (!isObj(golden)) return out;
  for (const [k, v] of Object.entries(golden))
    if (event[k] !== undefined && kindOf(event[k]) !== kindOf(v))
      out.push(`${k} is ${kindOf(event[k])}, the envelope has ${kindOf(v)}`);
  return out;
}
