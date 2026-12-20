# @bivrotha/node

Server-side client for Bivrotha: consent-first events, profiles, preferences, flags, segments and recommendations. Zero runtime dependencies.

```
npm install @bivrotha/node
```

Formats: ESM only, Node 20.3 or later. From CommonJS use `await import("@bivrotha/node")`, or `require()` on Node 22 and later. Source maps ship with the package. Jest needs `transformIgnorePatterns` (or `--experimental-vm-modules`) for an ESM-only package; Vitest needs nothing.

```ts
import { Bivrotha } from "@bivrotha/node";

const bv = new Bivrotha({
  apiKey: process.env.BV_SECRET!, // bvk_...
  propertyId: process.env.BV_PROPERTY!, // required with a bvk_ key
  // region: "eu",                      // edge-eu.bivrotha.com; default https://edge.bivrotha.com
});

// Per request: only the purposes this visitor granted. Nothing is sent without one (fail-closed).
const visitor = bv.withConsent(["analytics", "personalization"]);
await visitor.track("signup", { plan: "free" }, { accountId: "u_123" }); // queued; false if not consented

process.on("SIGTERM", () => bv.shutdown()); // flushes the queue
```

Use the standard event names and money type (`{ amount: "12.30", currency: "EUR" }`) so profiles line up across sites:

```js
await visitor.track(
  "purchase",
  { order_id: "o1", revenue: { amount: "12.30", currency: "EUR" } },
  { accountId },
);
await visitor.group("store-9", { name: "Acme Cards", plan: "pro" }, { accountId }); // account -> store
await visitor.importEvents([
  {
    event: "purchase",
    occurredAt: "2026-03-01T12:00:00Z",
    props: {
      /* ... */
    },
  },
]); // history, up to 395 days
```

Vocabulary, schema modes, PII guard, sampling and imports: https://bivrotha.com/docs/events-and-schemas.

## Flags, evaluated locally

One rule set per process, kept current over a stream; each decision is an in-process function call.
Needs the property secret (`propertyId` + `apiKey`).

```js
const visitor = bivrotha.withConsent(["personalization", "analytics"]);
await visitor.flag("checkout_v2", accountId, { traits: { plan } }); // "control" | "b" ...; sticky per account
await visitor.flagValue("checkout_limits", accountId, { maxItems: 10 }); // typed: boolean, number, string or JSON
```

The rule set is fetched once (`GET /v1/flags`), cached, and refreshed by a server-sent stream (`new Bivrotha({ ..., flags: { stream: true } })`) or by polling. Evaluation is in memory and matches the engine and the browser SDK bucket for bucket.

```ts
const variant = await visitor.flag("new_checkout", "u_1", { fallback: "control" });
const decision = await visitor.flagDecision("pricing", "u_1"); // { variant, value, exposure, reason }
const all = await visitor.flags("u_1");

// hot path: no await, no request. The fallback until the rule set is in memory.
await bivrotha.flagsReady();
const v = visitor.flagSync("new_checkout", "u_1", { fallback: "control" });
const doc = await bivrotha.flagsDocument(); // the GET /v1/flags body, to pass to a browser as `bootstrap.flags`
```

`LocalFlags` (`bv.flags()` in older docs) is deprecated: the client methods above are the flags API and are what the 1.0 freeze covers.

Without the `personalization` purpose every flag returns its fallback and no `$exposure` is sent. With it, the first time a subject is bucketed into a variant a `$exposure` event is queued (with `analytics` consent).
Rule format, operators and experiments: https://bivrotha.com/docs/flags.

Purposes accept either form (`analytics` or `PURPOSE_ANALYTICS`). Stored consent and revoke:

```js
await bivrotha.consent.set(userId, ["analytics"], { deny: ["advertising"] });
await bivrotha.consent.get(userId); // { found, purposes, receipts }
const r = await bivrotha.consent.revoke(userId, ["advertising"]); // r.effects says what happens next
```

## Consent and purposes

`Purpose` is a union. Both forms are accepted everywhere: `"analytics"` and `"PURPOSE_ANALYTICS"` (the British `"personalisation"` too). An unknown purpose throws.

| Purpose           | Use                                             |
| ----------------- | ----------------------------------------------- |
| `analytics`       | product analytics, counts (default for `track`) |
| `personalization` | profiles, preferences, flags                    |
| `recommendations` | ranking items (default for `recommend`)         |
| `advertising`     | ad audiences and conversion APIs                |
| `measurement`     | attribution and lift                            |
| `research`        | aggregated research                             |
| `security`        | fraud and abuse                                 |
| `clean_room`      | two-party collaboration                         |

`withConsent(purposes)` and `forRequest({ consent, subject, context })` return light clients that share the parent's queue, token and caches.

`purpose: "inherit"` sends the event with no purposes and needs no local consent: the edge gives it the subject's stored consent purposes, else the region's default purposes, else counts it in the anonymous lane. The receipt says which (`purposes`, `purposesSource`).

```ts
await bv.track(
  "order_completed",
  { order_id: "o_1" },
  { accountId: "u_1" },
  { purpose: "inherit" },
);
```

## Subjects

The third argument of `track` (and the argument of `identify`, `traits`, `group`) is `{ anonymousId?, accountId? }`.

| You pass          | Sent as `subject`                 | The edge stores it under                                                                                         |
| ----------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `{ accountId }`   | `{ accountId }`                   | the account id                                                                                                   |
| `{ anonymousId }` | `{ propertyIdScoped }`            | the anonymous id                                                                                                 |
| both              | `{ propertyIdScoped, accountId }` | the anonymous id, linked to the account                                                                          |
| neither           | `{}`                              | nothing: the event is counted in the anonymous lane (`no_subject`) and reaches no profile; the client warns once |

From a server that only knows the account, pass `{ accountId }` and nothing else. Never pass one constant `anonymousId` for many accounts: that would link them into one person. The edge ignores an anonymous id it sees with more than 3 account ids in 24 hours and the receipt warns `shared_anonymous_id`.

Event names are sent as you give them: the edge stores "Order Completed" as `order_completed`, keeps the original in `attributes.$original_name` and the receipt warns `name_normalised`. Policy, schema, audience and analytics inputs normalise the same way.

Before this release the client copied the account id into `propertyIdScoped`, and used the event id when no id was given.

## Options

| Option                                                  | Default                                       |                                                                                                                                             |
| ------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl` / `region`                                    | `https://edge.bivrotha.com`                   | `region`: `us`, `eu`, `uk`, `apac`                                                                                                          |
| `apiKey` + `propertyId`, or `clientId` + `clientSecret` |                                               | property secret, or OAuth client credentials (`tokenUrl`, default `https://app.bivrotha.com/api/oauth/token`, cached JWT)                   |
| `consent`                                               | none (sends nothing)                          |                                                                                                                                             |
| `flushAt`                                               | 20                                            | events per batch; `1` sends each on its own                                                                                                 |
| `flushIntervalMs`                                       | 5000                                          |                                                                                                                                             |
| `maxQueueSize`                                          | 1000                                          | beyond it events are dropped and reported to `onError`                                                                                      |
| `queueStore`                                            | none (memory only)                            | where a batch goes when the edge is unreachable, replayed later: [Durable queue](#durable-queue)                                            |
| `onDrop(events, reason, err?)`                          | none                                          | events the client gives up on: `queue_full`, `send_failed`, `shutdown`                                                                      |
| `timeoutMs`                                             | 10000                                         | per attempt                                                                                                                                 |
| `retry`                                                 | `{ maxRetries: 3, baseMs: 100, maxMs: 5000 }` | full jitter on 408, 429, 5xx and network errors; honours `Retry-After`; the `Idempotency-Key` is reused across retries                      |
| `dispatcher`                                            |                                               | an undici `Agent` (keep-alive) or `ProxyAgent` (proxy), passed to `fetch`                                                                   |
| `logger`                                                |                                               | `{ debug, warn, error }`                                                                                                                    |
| `onError(err, { op, events })`                          | `logger.error` or `console.error`             | failures of queued sends, flag and config refresh                                                                                           |
| `onRequest(r)`                                          | none                                          | before each attempt: `{ client, op, method, url, path, attempt, requestId, bytes?, idempotencyKey? }`                                       |
| `onResponse(r)`                                         | none                                          | after each attempt: the same plus `status` (0 on a network error), `durationMs`, `ok`, `willRetry`, `error?`                                |
| `onCall(c)`                                             | none                                          | once per call, after its last attempt: `{ client, op, method, path, attempts, status, durationMs, requestId, idempotencyKey?, ok, error? }` |
| `requestId()`                                           | a UUIDv7                                      | makes the `X-Request-Id` of each attempt                                                                                                    |
| `tracer`                                                | none                                          | an OpenTelemetry-shaped tracer: one `bivrotha.<op>` span per call, its `traceparent` sent on every attempt                                  |
| `traceparent()`                                         | none                                          | the `traceparent` to send when there is no `tracer`                                                                                         |
| `beforeSend(envelope)`                                  |                                               | edit, or return `null` to drop                                                                                                              |
| `trackingPlan`, `validate`                              | `validate: "warn"` outside production         | runtime validation of `track`                                                                                                               |
| `remoteConfig`                                          | `true` (refresh 60 s)                         | reads `GET /v1/sdk-config`                                                                                                                  |
| `flags`                                                 | `{ stream: false, pollMs: 30000 }`            | local flag evaluation; `bootstrap` seeds the ruleset                                                                                        |
| `disabled`                                              | `false`                                       | accept every call, send nothing; reads return empty                                                                                         |
| `fetch`, `sleep`                                        | global                                        | for tests and custom runtimes                                                                                                               |

## Calls

```ts
// Events: queued and batched. Await flush() before a serverless function returns.
await visitor.track(
  "purchase",
  { amount: 20, currency: "EUR" },
  { accountId: "u_1" },
  {
    purpose: "analytics",
    consentRef: "cmp-receipt-123",
    occurredAt: new Date(),
    context: { ip, userAgent, locale: "en-GB", page: { url, referrer } },
  },
);
await visitor.batch([{ event: "page_view", props: { path: "/" } }]); // sent now, returns count
// One rejected event fails the whole call with a 400 and nothing is stored:
await visitor.batch([{ event: "order_completed", props: { order_id: "o_1" } }], { atomic: true });
// History: chunks of 1000, returns the nine receipt counters added up, plus skipped
const sum = await visitor.importEvents([{ event: "signup", occurredAt: "2026-01-05T10:00:00Z" }]);
// sum.accepted, sum.rejected, …; pass { atomic: true } for all or nothing per chunk
await visitor.flush();

// Identity
await visitor.identify({ accountId: "u_1", contact: { email: "A@B.co" }, traits: { plan: "pro" } });
const linked = await visitor.alias(anonymousId, "u_1"); // at login: { profileId, merged, ... }
await visitor.traits({ accountId: "u_1" }, { stores: 3 });
await visitor.group("store_9", { plan: "team" }, { accountId: "u_1" });

// Reads
const profile = await bv.profile("u_1", {
  purpose: "personalization",
  include: ["interests", "segments"],
});
// unknown subject -> { known: false }
const feats = await bv.features("u_1", ["affinity:*", "intent"], { purpose: "personalization" });
// { "affinity:commerce.fashion": 0.7, intent: 2 }; {} without personalization consent. See docs/guides/profiles.md#feature-keys-and-globs
const { member, since } = await bv.segments.isMember("vip", "u_1");
const { items } = await bv.recommend({ subject: "u_1", candidateIds: ["i1", "i2"], limit: 10 });
// One attempt, never retried, 1000 ms (`recommendTimeoutMs` or the call's `timeoutMs`). A 429, a 5xx, a
// timeout or a network error resolve { items: [], fallback: "unavailable", error } and call `onError`;
// a 400, 401, 403, 404, 413 or 421 throws. `throwOnError: true` makes every failure throw.
const { event } = await bv.events.get(eventId); // event.status: queued / stored / quarantined …

// Preferences (stated values; inference never overwrites them)
await visitor.preferences.set("u_1", { size: "M", brands: ["acme"] });
await bv.preferences.get("u_1");

// Stored consent
await bv.consent.set("u_1", ["analytics"], { source: "cmp", receipt: "r-123" });
await bv.consent.get("u_1");
await bv.consent.revoke("u_1"); // all purposes; or pass a list

// Profile changes: poll, or follow the SSE stream (reconnects from the last id; abort to stop)
const { changes, next } = await bv.changes({ after: "0" });
const ac = new AbortController();
for await (const ch of bv.changeStream({ after: next, signal: ac.signal })) console.log(ch.kind);
```

Edge routes used: `POST /v1/events`, `/v1/batch`, `/v1/identify`, `/v1/traits`, `/v1/recommend`, `/v1/consent/revoke`; `GET /v1/profiles/{subject}`, `/v1/profiles/{subject}/features`, `/v1/segments/{id}/membership/{subject}`, `/v1/events/{id}`, `/v1/flags`, `/v1/flags/stream` (SSE), `/v1/profiles/changes`,
`/v1/profiles/changes/stream` (SSE), `/v1/sdk-config`; `GET|PUT /v1/profiles/{subject}/preferences`, `/v1/consent/{subject}`.

## Typed events

```ts
type Events = {
  signup: { plan: "free" | "pro" };
  purchase: { amount: number; currency: string };
};
const bv = new Bivrotha<Events>({ ..., trackingPlan: {
  signup: { required: ["plan"], properties: { plan: "string" } },
  purchase: { required: ["amount", "currency"], properties: { amount: "number", currency: "string" }, additional: false },
}, validate: "throw" });
bv.track("signup", { plan: "team" }); // compile error
```

With `validate: "warn"` (the default outside `NODE_ENV=production`) violations are logged; `"throw"` rejects with a `BivrothaError` whose `code` is `invalid_event` and `fields` lists each problem.

To type every client without the type parameter, generate the plan once and let it merge into
`Register` of this package:

```sh
npm i -D @bivrotha/cli && npx bivrotha login   # once
npx bivrotha generate --live --format ts-augment --register=@bivrotha/node --out src
```

`new Bivrotha()` is then typed by the plan (`track("sigup", {})` is a compile error), and
`bivrotha generate flags --register=@bivrotha/node` types `flag` and `flagValue` keys, variants
and values. In a monorepo name every package the file should type:
`--register=@bivrotha/sdk,@bivrotha/node,@bivrotha/react-native`.

## Errors

Every failure is a `BivrothaError`: `status` (0 for network), `code` (`invalid_envelope`, `rate_limited`, …), `message`, `fields: [{ path, rule }]`, `requestId`, `retryAfter` (seconds), `docs`, and `retryable`.

A `429 rate_limited` is a `RateLimitError`: `scope` names the bucket that refused (`property`, `ip`, `org`, `org_dev`, `origin`, `import_property`, `import_org`, `lookalike`, `engine`), `limit` is its refill in requests per second, `burst` its capacity, `retryAfterMs` the wait until one request passes (the client waits that long before it retries) and `rateLimit` the `RateLimit-*` headers. After any call, `bv.rateLimit` is `{ limit, remaining, resetSeconds, scope }` from the last answer that carried them.

Three subclasses, raised by both the edge client and `Admin`: `PlanUpgradeRequiredError` (402
`plan_upgrade_required`; `requiredPlan`, `feature`), `InvalidCursorError` (code `invalid_cursor`:
start paging again without a cursor) and `ServerOnlyError` (403 `server_only`: a public key asked
about a known user).

## Instrumentation

Every call is one row you can log, time or trace, with no wrapper around `fetch`:

```ts
const bv = new Bivrotha({
  propertyId,
  apiKey,
  onCall: (c) => rows.push(c), // { op: "recommend", status: 200, attempts: 1, requestId, durationMs, ... }
});
await bv.recommend({ strategy: "trending" });
```

`onRequest` and `onResponse` fire once per attempt (`attempt` is 0-based; `willRetry` is true on a
response the client is about to retry), `onCall` once per call after the last attempt. A call that
is retried keeps its `Idempotency-Key` and gets a new request id on each attempt; `onCall` reports
the last. `op` is the route's name (`batch`, `events`, `recommend`, `profileFeatures`, ...: a key of
the routes table), `oauth.token` for the token call, and the operationId (`getBilling`) on the
management client. A hook that throws is ignored: it never fails a request.

Every attempt sends the id as `X-Request-Id`; the edge returns it, errors carry it as
`BivrothaError.requestId` (a network error carries the id that was sent), and
`GET /api/v1/requests?requestId=<id>` finds the request by that id.

Tracing needs no dependency. Pass any OpenTelemetry tracer:

```ts
import { trace } from "@opentelemetry/api";
const bv = new Bivrotha({ ..., tracer: trace.getTracer("my-service") });
```

Each call is one client span `bivrotha.<op>` with `http.request.method`, `url.path`,
`http.response.status_code`, `bivrotha.request_id`, `bivrotha.attempts` and
`bivrotha.idempotency_key`; each attempt is a span event, and the span's `traceparent` header goes
on every attempt. Without a tracer, `traceparent: () => string | undefined` supplies one. The
`Admin` client takes the same options (`attempt` is always 0: it does not retry).

## Durable queue

Events wait in memory until a batch is sent, so a process that exits while the edge is unreachable loses them. Give the client a `queueStore` and a batch that failed for a transient reason (a network error, 408, 429 or 5xx after the retries) is kept and replayed:

```ts
import { Bivrotha } from "@bivrotha/node";
import { fileQueueStore } from "@bivrotha/node/queue-file";

const bv = new Bivrotha({
  apiKey: process.env.BV_SECRET!,
  propertyId: process.env.BV_PROPERTY!,
  queueStore: fileQueueStore({ dir: "/var/lib/myapp" }), // <dir>/bivrotha-outbox.jsonl, 50 MB by default
  onDrop: (events, reason, err) => log.warn({ reason, count: events.length, err }),
});
```

- The store is replayed when the client is built and after every successful flush, `flushAt` events at a time, one drain at a time. `shutdown()` flushes, then pushes anything still unsent to the store (or hands it to `onDrop(..., "shutdown")` when there is none).
- Events keep their `eventId`, so the edge de-duplicates a replay exactly like a retry. A 4xx the edge will never accept (400, 401, 422 ...) is never stored, since it would fail on every replay: it goes to `onDrop` with `send_failed`.
- `fileQueueStore({ dir, maxBytes = 50 MB })` is in its own subpath, so Workers and Deno bundles never import `node:fs`. It appends one envelope per line to `bivrotha-outbox.jsonl` (the same name and format as the Go SDK); `take()` renames the file to `.draining` first, and a leftover `.draining` file is replayed first after a crash. A push past `maxBytes` is refused and the batch goes to `onDrop`. One process per directory.
- `redisQueueStore(client, { key = "bivrotha:outbox", maxLen = 100000 })` from `@bivrotha/node/queue-redis` takes any client shaped `{ rpush(key, ...values), lpop(key, count), llen(key) }`, the methods of the common Node Redis clients; no client library is a dependency. For a client with other method casing, adapt it in three lines:

```ts
const store = redisQueueStore({
  rpush: (k, ...v) => client.rPush(k, v),
  lpop: (k, n) => client.lPopCount(k, n),
  llen: (k) => client.lLen(k),
});
```

- Your own store implements `QueueStore`: `push(batch)`, `take(max)` (removes what it returns) and optionally `size()`.
- `maxQueueSize` (default 1000) still bounds the in-memory queue; an event past it goes to `onDrop(events, "queue_full")`.

## Remote config

The SDK reads the same per-property document as the browser SDK (`GET /v1/sdk-config`, sent with the property secret): `enabled: false` (kill switch), `disabledEvents`, `allowEvents`, `denyEvents` (globs, `*` matches any run), `sampling.default` and `sampling.events.<name>` (keep-rate 0..1), and `redact` (attribute keys). It applies at send time, so a change takes effect within `refreshMs` without a deploy. A property without a document sends everything.

## Framework middleware

```ts
import { express, fastify, nextRequest } from "@bivrotha/node/middleware";

app.use(express(bv)); // req.bivrotha
app.register(fastify(bv)); // request.bivrotha (untyped); flushes on close

// Next.js route handler / middleware, or any Fetch runtime
export async function POST(req: Request) {
  const v = nextRequest(bv, req);
  await v.track("form_submitted", {});
  after(() => bv.flush()); // next/server
}
```

### Fastify, typed

```ts
import Fastify from "fastify";
import bivrothaFastify from "@bivrotha/node/fastify";

const app = Fastify();
await app.register(bivrothaFastify(bv)); // flushes when the app closes
app.get("/", async (request) => request.bivrotha.track("page_viewed", {})); // request.bivrotha: RequestClient
```

`@bivrotha/node/fastify` adds `bivrotha: RequestClient` to `FastifyRequest`, so `request.bivrotha` is typed, not `any`. It is a subpath of its own so projects that import only `@bivrotha/node/middleware` and have no Fastify installed still type-check. Tested with Fastify 4 and 5 (`fastify` is an optional peer dependency, `>=4.0.0 <6`). See the [Fastify quickstart](https://bivrotha.com/docs/quickstarts/fastify).

Each helper reads the `bvr_consent` cookie (`analytics,personalization` or a JSON array; unknown names ignored), the `bvr_aid` anonymous id cookie, the client IP (first `X-Forwarded-For`, then `X-Real-IP`, then the socket; `trustProxy: false` to use only the socket), `User-Agent`, `Accept-Language` and the URL. Override with `consent(h)` and `accountId(h)`. When `consentCookie` / `anonymousIdCookie` are not set, the old names `bv_consent` and `bv_aid` are still read if the new ones are absent; the new names win when both are present. Setting an option names the cookie exactly, with no fallback.

### Where the consent and id cookies come from

The browser SDK writes both cookies; the middleware reads them. In the browser:

```ts
init({ propertyKey: "bvp_...", storage: "cookie", consentCookie: true });
```

and on the server `app.use(express(bv))`. With `storage: "cookie"` the anonymous id is in `bvr_aid` once analytics consent is granted; with `consentCookie: true` the granted purposes are in `bvr_consent` as a comma list of short names (`analytics,personalization`), and the cookie is deleted when nothing is granted. The consent cookie holds no identifier and does not depend on `storage`. So a request from that browser reaches the middleware with the visitor's consent and id, and a visitor who revokes consent sends nothing from the server on the next request. A named browser instance (`name: "shop"`) uses `bvr_shop_aid` and `bvr_shop_consent`: pass those names in `anonymousIdCookie` and `consentCookie`.

Before 0.5 nothing wrote the `bv_consent` cookie: the application had to set it, and the middleware's `bv_aid` default did not match the browser SDK's `bvr_aid`. If you still set your own cookie, keep doing so under the old names (they are read as a fallback) or pass `consent: (h) => ...` to read your own consent record.

## Management client

`new Admin({ environment: "dev" })` reads and writes the dev [environment data space](https://bivrotha.com/docs/concepts/environments) of an org with environment isolation (`prod`, `staging` or `dev`; default `prod`); it is sent as `?environment=` on every call.

```ts
import { Admin } from "@bivrotha/node/admin";
const admin = new Admin({ token: process.env.BV_TOKEN!, orgId });
await admin.properties.list();
await admin.keys.issue({ propertyId, scopes: ["ingest"] });
await admin.schemas.put({ eventName: "signup", jsonSchema: { type: "object" } });
// definition is typed (AudienceDefinition; JSON Schema at GET /audiences/schema)
await admin.audiences.create({
  name: "Trial users",
  definition: { version: 2, root: { op: "leaf", predicate: { type: "recency", within_days: 7 } } },
});
await admin.flags.put(propertyId, { key: "new_checkout", enabled: true, default_variant: "control", variants: [...], audience: null, rollout_pct: 10 });
await admin.flags.kill(propertyId, "new_checkout", "error spike"); // off on every SDK next refresh
await admin.schemas.get("signup");          // GET /schemas/{event}
await admin.sensitiveTerms({ version: 2 }); // the sensitive-term list (terms, languages, strength, version)
await admin.checkSensitivity({ eventName: "listing_viewed", locale: "de-AT", attributes: { title: "Cancer ribbon" } }); // scan a payload, stores nothing
await admin.schemaSettings.put({ eventName: "listing_viewed", subjectMatter: { title: "item" } }); // fields that describe an item, not the person
await admin.catalog.upsert(items);          // chunks of 1000
await admin.sources.list();                 // also destinations, journeys, predictions,
await admin.destinations.catalog();         // connectors, transformations, consentSettings,
await admin.sdkConfig.put(propertyId, cfg, { confirmProd: true }); // sdkConfig
await admin.billing.get();                  // plan, usage vs quota, warnings, forecast
await admin.billing.invoices();             // newest first
await admin.request("GET", "/journeys");    // any other route
```

Aspects, paging and the event vocabulary:

```ts
const page = await admin.aspects.list({ domain: "demographics", limit: 50 }); // { items, total, nextCursor }
for await (const a of admin.aspects.all({ search: "age" })) console.log(a.key);
await admin.aspects.get("demographics.age_band", 2); // + relations, graph
await admin.aspects.version(); // release number of the standard map
for await (const c of admin.aspects.allChanges({ since: 3, affected: true }))
  console.log(c.key, c.change);
await admin.aspects.domains();
await admin.aspects.setOverride("demographics.age_band", { label: "Age group" });
await admin.aspects.clearOverride("demographics.age_band");
// any keyset-paged list: follows nextCursor until null, keeps your sort and filters
for await (const a of admin.paginate("/audiences", { sort: "-createdAt", limit: 200 })) {
}
await admin.vocabulary.install({ version: "v1", merge: true }); // { vocabulary, events }
(await admin.billing.get()).devLookups; // { used, limit }
```

Catalog writes also work from the edge client with its server key:
`await bv.catalog.upsert(items, { catalog: "shop" })` (PUT `/api/v1/catalogs/items` on
`managementUrl`, default `https://app.bivrotha.com`, in chunks of 1000). With
`{ mode: "replace" }` the items not sent are deleted; more than 1000 items go through a replace
session (begin, chunks, commit), so nothing is deleted until every chunk is in. An upsert replaces
each item (omitted fields are cleared); `bv.catalog.patch([{ id, price: 80, brand: null }], { catalog })`
changes only the fields sent (`null` clears, unknown ids come back in `notFound`, chunks of 1000).
Items may carry `updatedAt` or `version`: an older write is skipped and returned in `skipped`
(PUT and PATCH answers). A file at an https url loads in the background:
`const { id } = await bv.catalog.import({ url, catalog: "shop", mode: "replace" })`, then
`await bv.catalog.waitForImport(id)` (progress and rejected-line counts in `.progress`).

Base URL `https://app.bivrotha.com`, paths under `/api/v1`, bearer token from `net login` or a CI token.

Every other operation is typed from the app's OpenAPI document. `npm run gen:admin` (or
`node scripts/gen-admin.mjs --from openapi.json`) writes `src/admin.gen.ts`: the request and response
schema types, `ADMIN_OPERATIONS` (method and path by operationId) and `callAdmin(admin, id, args)`,
which checks path parameters, query and body against the document. It ships as
`@bivrotha/node/admin-gen`:

```ts
import { callAdmin } from "@bivrotha/node/admin-gen";
await callAdmin(admin, "getSourcesByIdStats", { path: { id } }); // operationId
```

It is regenerated from the management API's OpenAPI document, and the release check fails when
the committed file is stale.

### Every operation by name: `admin.api`

`admin.api.<group>.<method>(args)` is the complete, typed management API. The groups written by hand
above (`admin.keys`, `admin.flags`, ...) are shortcuts with their own signatures; anything they do not
cover is here. Arguments are `{ path, query, body }`, the answer is typed from the OpenAPI document
(no `any`), and `dryRun: true` returns what the write would do.

```ts
const admin = new Admin({ token: process.env.BIVROTHA_TOKEN, orgId });
const sources = await admin.api.sources.list({});
const stats = await admin.api.sources.stats({ path: { id: sources.items[0].id } });
// the same call by operationId:
await callAdmin(admin, "getSourcesByIdStats", { path: { id: sources.items[0].id } });
```

A name is `x-sdk-name` in the OpenAPI document, worked out once on the server from the method and
path (`GET /sources/{id}/stats` is `sources.stats`; `POST /keys/{id}/rotate` is `keys.rotate`; a
collection is `list` and `create`, an item `get`, `update` and `delete`). The lock file
`scripts/admin-names.json` pins the name of every operation, so tidying a path never renames a method
you call: `node scripts/gen-admin.mjs --check` fails, printing the old and the new name, until the
rename is made on purpose and the old name is kept as a `@deprecated` alias. `bivrotha api <group.method>`
takes the same names.

<!-- admin-api:start (generated by scripts/gen-admin.mjs) -->

| `admin.api.` group      | Methods                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account`               | `createExports`, `createImports`, `deleteExports`, `deleteImports`, `export`, `exportSchema`, `exports`, `getExports`, `getImports`, `imports`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `agents`                | `consent`, `events`, `me`, `preview`, `sandbox`, `sandboxReset`, `tokens`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `analytics`             | `attribution`, `breakdown`, `content`, `createDashboards`, `createMonitors`, `createReports`, `dashboards`, `dashboardsShare`, `deleteDashboards`, `deleteDashboardsShare`, `deleteMonitors`, `deleteReports`, `deleteReportsShare`, `deleteShares`, `events`, `funnel`, `getDashboards`, `getMonitors`, `getReports`, `jobs`, `ltv`, `monitors`, `monitorsAlerts`, `mrr`, `paths`, `query`, `reports`, `reportsRun`, `reportsShare`, `retention`, `series`, `shared`, `shares`, `timeToConvert`, `updateDashboards`, `updateMonitors`, `updateReports`                                                                                                                                                                                                  |
| `analyticsDashboards`   | `run`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `analyticsJobs`         | `get`, `remove`, `result`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `analyticsReports`      | `deliveryCsv`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `aspects`               | `changes`, `collisions`, `createCustom`, `createProposals`, `custom`, `deleteCustom`, `deleteDomainsOverride`, `deleteMappings`, `deleteOverride`, `deleteProposals`, `domains`, `folds`, `get`, `getCustom`, `getMap`, `getProposals`, `index`, `list`, `map`, `mappings`, `proposals`, `question`, `questions`, `replaceCustom`, `replaceDomainsOverride`, `replaceMappings`, `replaceOverride`, `search`, `sizeConversions`, `suggest`, `types`, `updateCustom`, `usage`, `usageScan`                                                                                                                                                                                                                                                                 |
| `aspectsNdjson`         | `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `assistant`             | `createDrafts`, `createDraftsById`, `drafts`, `getDrafts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `audiences`             | `catalog`, `cohort`, `create`, `createDestinations`, `createMembers`, `createTemplates`, `delete`, `deleteDestinations`, `deleteMembers`, `destinations`, `destinationsDeliveries`, `destinationsRotateSecret`, `destinationsSync`, `destinationsTest`, `export`, `funnel`, `get`, `getMembers`, `getVersions`, `groups`, `list`, `listVersions`, `lookalike`, `members`, `membersImport`, `membersImports`, `membersImportsUnresolved`, `overlap`, `patch`, `preview`, `recommend`, `replaceCatalog`, `replaceMembers`, `schema`, `similarInterests`, `templates`, `update`, `versionsActivate`                                                                                                                                                         |
| `audit`                 | `actions`, `list`, `revert`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `auditExport`           | `create`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `auth`                  | `device`, `deviceToken`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `batch`                 | `run`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `billing`               | `create`, `deleteIdentity`, `entitlements`, `identity`, `invoices`, `limits`, `list`, `replaceIdentity`, `replaceLimits`, `sla`, `slaClaims`, `usage`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `catalogs`              | `createFeeds`, `createItemsImport`, `createSensitivity`, `delete`, `deleteFeeds`, `deleteItems`, `deleteItemsImport`, `deleteItemsReplace`, `deleteSlots`, `deleteVectors`, `feeds`, `feedsColumns`, `feedsHook`, `feedsRotateToken`, `feedsRun`, `fold`, `items`, `itemsImport`, `itemsImportRejects`, `itemsReplace`, `itemsReplaceCommit`, `itemsScore`, `list`, `replaceFeeds`, `replaceItems`, `replaceSettings`, `replaceSlots`, `sensitivity`, `settings`, `slots`, `stats`, `update`, `updateFeeds`, `updateItems`                                                                                                                                                                                                                               |
| `changelog`             | `diff`, `feed`, `list`, `publish`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `collaborations`        | `create`, `createRuns`, `createWorkspaces`, `decision`, `get`, `getWorkspaces`, `inputs`, `invitesAccept`, `list`, `runs`, `workspaces`, `workspacesInvites`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `computedTraits`        | `delete`, `list`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `config`                | `approvals`, `createApprovals`, `createApprovalsById`, `drift`, `getApprovals`, `policy`, `policyKinds`, `replacePolicy`, `replaceState`, `state`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `connectors`            | `backfill`, `catalog`, `create`, `createBackfill`, `delete`, `get`, `getByConnectorBySourceKey`, `list`, `secretRotate`, `stats`, `test`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `consent`               | `analytics`, `changes`, `cmpKeys`, `cmpKeysTest`, `coverage`, `deleteRegionGroups`, `deleteTombstones`, `getSettingsVersions`, `memberPolicy`, `noticesImpact`, `preferenceCentre`, `purposes`, `regionGroups`, `regionGroupsBuiltin`, `replaceCmpKeys`, `replaceMemberPolicy`, `replacePreferenceCentre`, `replaceRegionGroups`, `replaceRightsPolicy`, `replaceSettings`, `rightsPolicy`, `sensitiveTerms`, `settings`, `settingsResolve`, `settingsVersions`, `settingsVersionsActivate`, `subject`, `subjects`, `tombstones`, `updateSettings`                                                                                                                                                                                                       |
| `dataHealth`            | `list`, `sensitivity`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `debug`                 | `explain`, `fixture`, `traces`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `deletionRecords`       | `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `deprecations`          | `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `destinations`          | `bindings`, `bindingsSync`, `catalog`, `connectSessions`, `create`, `createBindings`, `createConnectSessions`, `dataFlow`, `delete`, `deleteBindings`, `deleteOauth`, `deliveries`, `functionsPreview`, `get`, `getDeliveries`, `getReplays`, `jobs`, `list`, `listDataFlow`, `oauthStart`, `preview`, `replace`, `replay`, `replays`, `resume`, `rotateSecret`, `stats`, `sync`, `test`, `update`, `versions`                                                                                                                                                                                                                                                                                                                                           |
| `docs`                  | `changes`, `feedback`, `getFeedback`, `search`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `dsr`                   | `bulk`, `create`, `createBulk`, `decision`, `export`, `exportDownload`, `get`, `getBulk`, `jurisdictions`, `list`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `events`                | `create`, `createRefunds`, `delete`, `deletions`, `discard`, `fate`, `get`, `getDeletions`, `heldCounts`, `list`, `policy`, `quarantineRelease`, `refunds`, `replace`, `replacePolicy`, `replay`, `restore`, `revenue`, `sensitiveTerms`, `sensitivityCheck`, `tail`, `update`, `updateByEventId`, `vocabulary`                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `experiments`           | `assignments`, `create`, `delete`, `get`, `list`, `results`, `start`, `stop`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `explainTemplates`      | `delete`, `list`, `preview`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `flags`                 | `copy`, `createKill`, `delete`, `deleteByKey`, `exclusionGroups`, `get`, `history`, `kill`, `list`, `replace`, `stats`, `update`, `versions`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `groupTokens`           | `policy`, `replacePolicy`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `handoff`               | `list`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `hostnames`             | `create`, `delete`, `get`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `identity`              | `alias`, `aliasBatch`, `conflicts`, `contacts`, `create`, `createRules`, `debug`, `deleteContacts`, `deleteExternal`, `deleteKinds`, `deleteRules`, `external`, `frozen`, `getRules`, `kinds`, `list`, `merges`, `rekey`, `replaceExternal`, `replaceKinds`, `replaceRules`, `review`, `rules`, `unmerge`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `imports`               | `cancel`, `create`, `get`, `list`, `rejected`, `resume`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `integrations`          | `catalog`, `create`, `createCatalog`, `deleteCatalog`, `deleteSources`, `getCatalog`, `list`, `replaceCatalog`, `updateSources`, `verify`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `interests`             | `aliases`, `aliasesApply`, `deleteAliases`, `getAliasesApply`, `normalize`, `replaceAliases`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `invitations`           | `accept`, `create`, `delete`, `get`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `jobs`                  | `cancel`, `get`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `journeys`              | `create`, `createById`, `delete`, `dryRun`, `get`, `list`, `publish`, `replaceSettings`, `schema`, `settings`, `stats`, `status`, `update`, `versions`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `keys`                  | `create`, `delete`, `get`, `list`, `rotate`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `knownIssues`           | `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `labels`                | `get`, `list`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `learn`                 | `create`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `legal`                 | `assurance`, `createDpa`, `dpa`, `subprocessors`, `transferImpact`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `licenses`              | `create`, `get`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `limits`                | `createIncreaseRequests`, `increaseRequests`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `listings`              | `create`, `get`, `list`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `logDrains`             | `create`, `delete`, `get`, `list`, `replay`, `test`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `lookalike`             | `backtests`, `backtestsSeries`, `budget`, `config`, `createBacktests`, `createSeeds`, `deleteSeeds`, `getBacktests`, `index`, `itemAudience`, `list`, `query`, `rebuild`, `replaceConfig`, `seeds`, `tune`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `mappings`              | `coverage`, `delete`, `deleteValues`, `interestContexts`, `list`, `replaceBulk`, `replaceInterestContexts`, `replaceValues`, `suggestions`, `suggestionsApply`, `unmapped`, `update`, `values`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `meta`                  | `outboundAddresses`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `milestones`            | `delete`, `list`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `network`               | `lift`, `list`, `members`, `taxonomy`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `networkInsights`       | `benchmarks`, `contribute`, `contribution`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `notices`               | `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `oauth`                 | `token`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `observability`         | `alerts`, `alertsAck`, `alertsSnooze`, `alertsUnack`, `channels`, `channelsTest`, `createChannels`, `deleteChannels`, `deleteChannelsById`, `deleteRules`, `deliveries`, `deliveriesStats`, `getAlerts`, `getChannels`, `metrics`, `replaceRules`, `rules`, `tail`, `updateChannels`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `openapi`               | `get`, `getByDate`, `versions`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `operatorAccess`        | `approve`, `deny`, `list`, `revoke`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `orgs`                  | `contactsConfirm`, `create`, `createRegionMigration`, `delete`, `get`, `list`, `regionMigration`, `replaceSettings`, `restore`, `settings`, `update`, `verification`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `predictions`           | `create`, `delete`, `deleteByName`, `get`, `list`, `listScores`, `scores`, `scoresHistory`, `scoresLookup`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `preferences`           | `definitions`, `deleteDefinitions`, `replaceDefinitions`, `replaceTopics`, `topics`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `profiles`              | `changeSettings`, `changes`, `changesSettings`, `createGroupsProposals`, `deleteGroups`, `deletePreferences`, `deletePushTokens`, `deleteStateRules`, `deleteTraits`, `deleteWearers`, `export`, `groups`, `groupsList`, `groupsProposals`, `groupsRelationship`, `groupsRelationshipConfig`, `list`, `lookup`, `nextQuestions`, `panel`, `panelLayout`, `preferences`, `pushTokens`, `replaceChangeSettings`, `replaceChangesSettings`, `replaceGroups`, `replaceGroupsRelationship`, `replaceGroupsRelationshipConfig`, `replacePanelLayout`, `replacePreferences`, `replacePreferencesBatch`, `replaceStateRules`, `replaceSubscriptions`, `replaceWearers`, `stateRules`, `subscriptions`, `traitsHistory`, `updatePreferences`, `wearers`, `whyNot` |
| `profilesFixtures`      | `get`, `put`, `remove`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `properties`            | `appClients`, `create`, `createMove`, `createOriginsDelegated`, `createRegionMove`, `createReset`, `createSeed`, `createVerify`, `debugLinks`, `delete`, `deleteMoves`, `deleteOriginsDelegated`, `deleteTestData`, `deletionRecord`, `get`, `getMoves`, `list`, `move`, `moves`, `movesAccept`, `movesReject`, `network`, `origins`, `originsDelegated`, `publicKeyRotate`, `readiness`, `regionMove`, `replace`, `replaceAppClients`, `replaceNetwork`, `replaceOrigins`, `reset`, `restore`, `seed`, `update`, `verify`                                                                                                                                                                                                                               |
| `propertyGroups`        | `create`, `delete`, `get`, `list`, `properties`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `recommend`             | `batch`, `bulk`, `bulkResults`, `create`, `createBulk`, `createEvaluations`, `createMonitors`, `deleteBulk`, `evaluations`, `getBulk`, `getEvaluations`, `monitors`, `replaceSettings`, `report`, `settings`, `strategies`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `reference`             | `get`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `requests`              | `list`, `stats`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `retention`             | `delete`, `list`, `replaceStores`, `stores`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `rights`                | `create`, `createPortal`, `createPreferencesHiddenItems`, `decision`, `deletePreferences`, `get`, `getPortal`, `list`, `portal`, `preferences`, `preferencesBranding`, `preferencesHiddenItems`, `preferencesMessages`, `preferencesMessagesOptOut`, `preferencesOptOut`, `preferencesUnsubscribe`, `replacePreferences`, `replacePreferencesConsent`, `replacePreferencesMessages`, `verify`, `viewToken`                                                                                                                                                                                                                                                                                                                                               |
| `roles`                 | `create`, `delete`, `get`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `schemas`               | `compatibility`, `createCompatibility`, `delete`, `deleteByEvent`, `get`, `getReinterpret`, `impact`, `list`, `reinterpret`, `replaceSettings`, `settings`, `update`, `versions`, `violations`, `vocabulary`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `scim`                  | `createGroups`, `createTokens`, `createUsers`, `deleteGroups`, `deleteTokens`, `deleteUsers`, `getGroups`, `getUsers`, `groupMappings`, `groups`, `replaceGroupMappings`, `replaceGroups`, `replaceUsers`, `serviceProviderConfig`, `tokens`, `updateGroups`, `updateUsers`, `users`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `sdk`                   | `conformance`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `sdkConfig`             | `list`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `sdkVersions`           | `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `sdks`                  | `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `security`              | `deleteVaultKey`, `leakReports`, `replaceVaultKey`, `vaultKey`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `securityPolicy`        | `list`, `report`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `segments`              | `create`, `get`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `serviceAccounts`       | `create`, `createFederations`, `createTokens`, `delete`, `deleteFederations`, `deleteTokens`, `federations`, `get`, `list`, `tokens`, `updateById`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sources`               | `create`, `delete`, `get`, `list`, `replace`, `rotate`, `stats`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `sso`                   | `delete`, `list`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `status`                | `createProbes`, `createRestoreTests`, `createSubscriptions`, `createSubscriptionsUnsubscribe`, `deleteSubscriptions`, `feed`, `freshness`, `getIncidents`, `incidents`, `incidentsImpact`, `list`, `maintenance`, `maintenanceIcs`, `probes`, `restoreTests`, `slosHistory`, `subscriptions`, `subscriptionsConfirm`, `subscriptionsDeliveries`, `subscriptionsTest`, `subscriptionsUnsubscribe`, `updateSubscriptions`                                                                                                                                                                                                                                                                                                                                  |
| `suite`                 | `create`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `support`               | `createTickets`, `getTickets`, `list`, `replaceAccount`, `tickets`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `taxonomy`              | `create`, `createProposals`, `getProposals`, `list`, `proposals`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `teams`                 | `create`, `createGrants`, `createMembers`, `delete`, `deleteGrants`, `deleteMembers`, `get`, `grants`, `list`, `members`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `tokens`                | `create`, `delete`, `get`, `list`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `transformationSecrets` | `delete`, `list`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `transformations`       | `create`, `createVersionsShadow`, `delete`, `deleteVersionsShadow`, `failures`, `failuresReplay`, `get`, `list`, `stats`, `test`, `update`, `versions`, `versionsActivate`, `versionsShadow`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `trash`                 | `delete`, `get`, `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `types`                 | `get`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `usage`                 | `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `users`                 | `create`, `delete`, `deleteMfa`, `deleteSessions`, `deleteSessionsByIdBySessionId`, `deleteTokens`, `get`, `list`, `mfaReset`, `sessions`, `tokens`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `versions`              | `get`, `getByKindByNameByN`, `revert`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `warehouse`             | `checks`, `connections`, `connectionsTest`, `createConnections`, `createConnectionsTest`, `createExports`, `createModels`, `deleteConnections`, `deleteExports`, `deleteModels`, `deleteModelsById`, `exports`, `exportsContracts`, `exportsSchemas`, `getConnections`, `getExports`, `getModels`, `getRuns`, `models`, `modelsPreview`, `modelsRun`, `replaceConnections`, `replaceModels`, `runs`, `updateExports`, `updateModels`                                                                                                                                                                                                                                                                                                                     |
| `webhooks`              | `create`, `createRelay`, `createRelayByToken`, `delete`, `deleteRelay`, `deliveries`, `deliveriesRedeliver`, `eventTypes`, `events`, `get`, `getDeliveries`, `list`, `redeliverMany`, `relay`, `replaceEventNames`, `replay`, `rotate`, `secretRotate`, `test`, `update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

<!-- admin-api:end -->

## Testing

The test kit is `@bivrotha/node/testing`, a subpath of this package and not a separate package.

```ts
import { createTestClient } from "@bivrotha/node/testing";

const t = createTestClient<Events>();
await signupHandler(t.client);
await t.expectTracked("signup", { plan: "pro" });
t.edge.flags = [...];                                  // serve flags
t.edge.profiles.u_1 = { traits: { plan: "pro" } };
t.edge.failNext(503);                                  // inject a failure
```

Every edge route has a fixture, a plain field or a function of the parsed request:

```ts
t.edge.recommendations = { items: [{ id: "sku_1", score: 0.9 }] }; // or (req) => ({ items: [...] })
t.edge.lookalike = { status: "no_consent" };
t.edge.features.u1 = { ltv: 120 };
t.edge.preferences.u1 = { color: "red" }; // a PUT updates it, history keeps the change
t.edge.consent.u1 = { purposes: ["analytics"] }; // consent.set / revoke change it
t.edge.eventFates["evt_1"] = { id: "evt_1", status: "quarantined" }; // default: stored
t.edge.changes = [change];
t.edge.emitChange(change2); // feed paging and the live stream
```

The management API has a double. An operation with no answer gets `404 no_fixture`:

```ts
import { memoryAdmin, matchers, webhookDelivery } from "@bivrotha/node/testing";

const m = memoryAdmin();
m.on("GET /flags/{key}", { key: "nav", enabled: true }); // by operationId, template or exact path
await myService(m.admin);
```

Matchers work with vitest and jest (`/// <reference types="@bivrotha/node/testing/vitest" />` or `.../jest` for the types):

```ts
expect.extend(matchers);
await expect(t).toHaveTracked("purchase", { order_id: "o1" });
expect(t.edge).toHaveCalled("POST /v1/recommend", { subject: "u1" });
expect(t).toHaveRecommended("home");
```

A signed webhook delivery, with a generated sample as its data:

```ts
const d = await webhookDelivery("audience_entered", undefined, { secret });
(await constructEvent(secret, d.body, d.headers)).type; // "audience_entered"
```

### Recorded fixtures

Record a real person once, replay them in every test (the server scrubs ids, contact details, free text and times unless you pass `--no-scrub`):

```sh
bivrotha events record --subject <any id of the person> --since 7d --out fixtures.json
```

```ts
import { createTestClient, loadFixture, replay } from "@bivrotha/node/testing";

const fixture = loadFixture("fixtures.json");
const { client, edge } = createTestClient<Events>();
edge.load(fixture); // flags, profile, audiences and recommendations of the person
await replay(client, fixture); // their events, oldest first, with the recorded ids and times
```

`edge.load` serves the profile under `fixture.subject` (`subject_1` in a scrubbed file), puts the subject in each recorded audience and answers `recommend` per slot from `edge.recommendations`. `bivrotha dev --fixtures fixtures.json` serves the same file from the local edge.

In CI without a test edge, `new Bivrotha({ disabled: true })` accepts every call and sends nothing. The full guide is [Testing server code](https://bivrotha.com/docs/guides/testing).

## Webhooks

Deliveries carry `X-Bivrotha-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` (`WEBHOOK_SIGNATURE_HEADER`). Verify against the **raw** body, before parsing; the default tolerance is 300 seconds either side.

```ts
import express from "express";
import { verifyWebhook, WEBHOOK_SIGNATURE_HEADER } from "@bivrotha/node";

app.post("/hooks/bivrotha", express.raw({ type: "application/json" }), async (req, res) => {
  const ok = await verifyWebhook(
    process.env.BV_WEBHOOK_SECRET!,
    req.body.toString("utf8"),
    req.get(WEBHOOK_SIGNATURE_HEADER),
  );
  if (!ok) return res.sendStatus(401);
  const event = JSON.parse(req.body.toString("utf8"));
  res.sendStatus(204);
});

// Next.js: const body = await req.text(); verifyWebhook(secret, body, req.headers.get("x-bivrotha-signature"))
```

`constructEvent` verifies the request and returns the typed event, for every Bivrotha webhook (data, management, alert, incident and journey). Narrow on `event.type` to get typed `event.data`:

```ts
import { constructEvent } from "@bivrotha/node";

app.post("/hooks/bivrotha", express.raw({ type: "application/json" }), async (req, res) => {
  let event;
  try {
    event = await constructEvent(process.env.BV_WEBHOOK_SECRET!, req.body, req.headers);
  } catch {
    return res.sendStatus(401); // BivrothaError, code webhook_signature_invalid
  }
  switch (event.type) {
    case "key.rotate":
      console.log("key rotated", event.data.target, event.data.detail.propertyId);
      break;
    case "audience_entered":
      console.log(event.data.profile_id, "entered", event.data.audience_id);
      break;
    default:
      break; // a type added after this SDK version: event.family is null, event.data untyped
  }
  res.sendStatus(204); // de-duplicate on event.deliveryId: retries and replays reuse it
});

// Next.js: constructEvent(secret, await req.text(), req.headers)
```

`WEBHOOK_TYPES` maps every type to its family and `SAMPLE_WEBHOOKS` holds a sample body of each, for tests. Pass `{ strict: true }` to refuse types this SDK version does not know (`webhook_unknown_type`). The types are generated from the API's OpenAPI `webhooks` section (`node scripts/gen-webhooks.mjs`).

## Test mode

`new Bivrotha({ test: true })`, or `BIVROTHA_TEST=1` in the environment, sends `X-Bivrotha-Test: 1` on
every edge call. The edge validates and answers as usual and keeps the events out of profiles, audiences,
destinations, billing and the network; reads return real data. An explicit `test` (including `false`)
wins over the environment, and the client logs one line at startup when test mode is on. See
[Test mode and sandboxes](https://bivrotha.com/docs/guides/test-mode).

## Runtimes

| Runtime                         | Status                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| Node.js 20.3+ (20, 22, 24)      | supported; all tests in CI on each                                                 |
| Bun 1.1+                        | supported; smoke test in CI (`test/runtime-smoke.mjs`)                             |
| Deno 2                          | supported via `npm:@bivrotha/node`; smoke test in CI                               |
| Cloudflare Workers (workerd)    | supported; pass `flushAt: 1` or call `ctx.waitUntil(bv.flush())`; smoke test in CI |
| Edge runtimes (edge-runtime VM) | supported; use `nextRequest` and `waitUntil`/`after` to flush; smoke test in CI    |

The SDK uses only `fetch`, Web Crypto, `TextEncoder`, `ReadableStream` and `AbortSignal`. Timers are `unref`'d so the queue never keeps a Node process alive; call `shutdown()` to flush on exit.

This repository is a read-only mirror of the SDK in the Bivrotha monorepo. Open issues [here](https://github.com/bivrotha-dev/bivrotha-node/issues/new?template=sdk.yml); changes land upstream and sync automatically.

## Options by release

The release that added each option of the public option types (TSDoc `@since`, or `sdk/since/node.json`).
Generated by `node tools/sdk-since.mjs`; `node tools/sdk-surface.mjs --check` fails when an option or
exported symbol has no release.

<!-- since:options:start -->
| Type                    | Option               | Since      |
| ----------------------- | -------------------- | ---------- |
| `AdminOptions`          | `baseUrl`            | 0.2.0      |
| `AdminOptions`          | `statusUrl`          | ?          |
| `AdminOptions`          | `token`              | 0.2.0      |
| `AdminOptions`          | `orgId`              | 0.2.0      |
| `AdminOptions`          | `fetch`              | 0.2.0      |
| `AdminOptions`          | `timeoutMs`          | 0.2.0      |
| `AdminOptions`          | `apiVersion`         | 0.4.0      |
| `AdminOptions`          | `environment`        | unreleased |
| `BatchOptions`          | `stopOnError`        | 0.4.0      |
| `BatchOptions`          | `atomic`             | 0.4.0      |
| `BatchOptions`          | `dryRun`             | unreleased |
| `BatchOptions`          | `idempotencyKey`     | unreleased |
| `CatalogImportOptions`  | `url`                | 0.4.0      |
| `CatalogImportOptions`  | `catalog`            | 0.4.0      |
| `CatalogImportOptions`  | `format`             | 0.4.0      |
| `CatalogImportOptions`  | `compression`        | 0.4.0      |
| `CatalogImportOptions`  | `mode`               | 0.4.0      |
| `CatalogImportOptions`  | `replaceId`          | 0.4.0      |
| `CatalogImportOptions`  | `maxRejects`         | 0.4.0      |
| `ClientOptions`         | `schemaVersions`     | 0.4.0      |
| `ClientOptions`         | `baseUrl`            | 0.2.0      |
| `ClientOptions`         | `region`             | 0.2.0      |
| `ClientOptions`         | `apiKey`             | 0.2.0      |
| `ClientOptions`         | `propertyId`         | 0.2.0      |
| `ClientOptions`         | `clientId`           | 0.2.0      |
| `ClientOptions`         | `clientSecret`       | 0.2.0      |
| `ClientOptions`         | `tokenUrl`           | 0.3.0      |
| `ClientOptions`         | `managementUrl`      | 0.3.0      |
| `ClientOptions`         | `consent`            | 0.2.0      |
| `ClientOptions`         | `actor`              | 0.4.0      |
| `ClientOptions`         | `timeoutMs`          | 0.2.0      |
| `ClientOptions`         | `apiVersion`         | 0.4.0      |
| `ClientOptions`         | `flushAt`            | 0.2.0      |
| `ClientOptions`         | `compress`           | 0.4.0      |
| `ClientOptions`         | `flushIntervalMs`    | 0.2.0      |
| `ClientOptions`         | `maxQueueSize`       | 0.2.0      |
| `ClientOptions`         | `queueStore`         | unreleased |
| `ClientOptions`         | `onDrop`             | unreleased |
| `ClientOptions`         | `retry`              | 0.2.0      |
| `ClientOptions`         | `maxRetries`         | 0.2.0      |
| `ClientOptions`         | `dispatcher`         | 0.2.0      |
| `ClientOptions`         | `logger`             | 0.2.0      |
| `ClientOptions`         | `onError`            | 0.2.0      |
| `ClientOptions`         | `beforeSend`         | 0.2.0      |
| `ClientOptions`         | `disabled`           | 0.2.0      |
| `ClientOptions`         | `test`               | 0.4.0      |
| `ClientOptions`         | `trackingPlan`       | 0.2.0      |
| `ClientOptions`         | `validate`           | 0.2.0      |
| `ClientOptions`         | `remoteConfig`       | 0.2.0      |
| `ClientOptions`         | `flags`              | 0.2.0      |
| `ClientOptions`         | `recommendCache`     | unreleased |
| `ClientOptions`         | `recommendTimeoutMs` | unreleased |
| `ClientOptions`         | `throwOnError`       | unreleased |
| `ClientOptions`         | `fetch`              | 0.2.0      |
| `ClientOptions`         | `sleep`              | 0.2.0      |
| `ConstructEventOptions` | `toleranceSec`       | 0.4.0      |
| `ConstructEventOptions` | `now`                | 0.4.0      |
| `ConstructEventOptions` | `event`              | 0.4.0      |
| `ConstructEventOptions` | `deliveryId`         | 0.4.0      |
| `ConstructEventOptions` | `strict`             | 0.4.0      |
| `ExportProfilesOptions` | `updatedAfter`       | unreleased |
| `ExportProfilesOptions` | `audience`           | unreleased |
| `ExportProfilesOptions` | `include`            | unreleased |
| `ExportProfilesOptions` | `keys`               | unreleased |
| `ExportProfilesOptions` | `purpose`            | unreleased |
| `ExportProfilesOptions` | `property`           | unreleased |
| `ExportProfilesOptions` | `source`             | unreleased |
| `ExportProfilesOptions` | `class`              | unreleased |
| `ExportProfilesOptions` | `pageSize`           | unreleased |
| `ExportProfilesOptions` | `cursor`             | unreleased |
| `FileQueueOptions`      | `dir`                | unreleased |
| `FileQueueOptions`      | `maxBytes`           | unreleased |
| `FlagStoreOptions`      | `load`               | 0.3.0      |
| `FlagStoreOptions`      | `stream`             | 0.3.0      |
| `FlagStoreOptions`      | `pollMs`             | 0.3.0      |
| `FlagStoreOptions`      | `onError`            | 0.3.0      |
| `FlagStoreOptions`      | `onChange`           | 0.3.0      |
| `InstrumentOptions`     | `onRequest`          | unreleased |
| `InstrumentOptions`     | `onResponse`         | unreleased |
| `InstrumentOptions`     | `onCall`             | unreleased |
| `InstrumentOptions`     | `requestId`          | 0.2.0      |
| `InstrumentOptions`     | `tracer`             | 0.4.0      |
| `InstrumentOptions`     | `traceparent`        | 0.4.0      |
| `InterestOptions`       | `limit`              | 0.4.0      |
| `InterestOptions`       | `minScore`           | 0.4.0      |
| `InterestOptions`       | `prefix`             | 0.4.0      |
| `LastEventsOptions`     | `limit`              | 0.4.0      |
| `LocalFlagsOptions`     | `mode`               | 0.3.0      |
| `LocalFlagsOptions`     | `pollMs`             | 0.3.0      |
| `LocalFlagsOptions`     | `environment`        | 0.3.0      |
| `LocalFlagsOptions`     | `exposures`          | 0.3.0      |
| `LocalFlagsOptions`     | `usage`              | unreleased |
| `LocalFlagsOptions`     | `lookup`             | 0.4.0      |
| `LocalFlagsOptions`     | `onChange`           | 0.3.0      |
| `LocalFlagsOptions`     | `onError`            | 0.3.0      |
| `MiddlewareOptions`     | `consentCookie`      | 0.2.0      |
| `MiddlewareOptions`     | `anonymousIdCookie`  | 0.2.0      |
| `MiddlewareOptions`     | `trustProxy`         | 0.2.0      |
| `MiddlewareOptions`     | `consent`            | 0.2.0      |
| `MiddlewareOptions`     | `accountId`          | 0.2.0      |
| `NextQuestionsOptions`  | `domain`             | ?          |
| `NextQuestionsOptions`  | `set`                | ?          |
| `NextQuestionsOptions`  | `exclude`            | ?          |
| `NextQuestionsOptions`  | `limit`              | ?          |
| `NextQuestionsOptions`  | `purposes`           | ?          |
| `ProfileAtOptions`      | `purpose`            | 0.4.0      |
| `ProfileAtOptions`      | `include`            | 0.4.0      |
| `ProfileAtOptions`      | `keys`               | 0.4.0      |
| `ProfileAtOptions`      | `property`           | 0.4.0      |
| `ProfileChangeSettings` | `interestThreshold`  | 0.4.0      |
| `ProfileChangeSettings` | `scoreDelta`         | 0.4.0      |
| `ProfileChangeSettings` | `updatedAt`          | 0.4.0      |
| `RedisQueueOptions`     | `key`                | unreleased |
| `RedisQueueOptions`     | `maxLen`             | unreleased |
| `RekeyOptions`          | `merge`              | unreleased |
| `RekeyOptions`          | `dryRun`             | unreleased |
| `RekeyOptions`          | `note`               | unreleased |
| `RemoteConfig`          | `consent`            | unreleased |
| `RemoteConfig`          | `enabled`            | 0.3.0      |
| `RemoteConfig`          | `disabledEvents`     | 0.3.0      |
| `RemoteConfig`          | `allowEvents`        | 0.3.0      |
| `RemoteConfig`          | `denyEvents`         | 0.3.0      |
| `RemoteConfig`          | `sampling`           | 0.2.0      |
| `RemoteConfig`          | `redact`             | 0.2.0      |
| `RemoteConfig`          | `batch`              | 0.2.0      |
| `RemoteConfig`          | `sdkVersions`        | unreleased |
| `RevertOptions`         | `approval`           | 0.4.0      |
| `RevertOptions`         | `confirmEnvironment` | unreleased |
| `SchemaSettings`        | `eventName`          | unreleased |
| `SchemaSettings`        | `compatibility`      | 0.4.0      |
| `SchemaSettings`        | `sensitive`          | 0.4.0      |
| `SchemaSettings`        | `subjectMatter`      | 0.4.0      |
| `SectionOptions`        | `scope`              | 0.4.0      |
| `SectionOptions`        | `property`           | unreleased |
| `SectionOptions`        | `interestContext`    | unreleased |
| `SectionOptions`        | `interests`          | 0.4.0      |
| `SectionOptions`        | `lastEvents`         | 0.4.0      |
| `SectionOptions`        | `minConfidence`      | ?          |
| `SendOptions`           | `actor`              | 0.4.0      |
| `SendOptions`           | `interactive`        | 0.4.0      |
| `SendOptions`           | `purpose`            | 0.2.0      |
| `SendOptions`           | `context`            | 0.2.0      |
| `SendOptions`           | `consentRef`         | 0.2.0      |
| `SendOptions`           | `occurredAt`         | 0.2.0      |
| `SendOptions`           | `eventId`            | 0.2.0      |
| `SendOptions`           | `wait`               | 0.4.0      |
| `SendOptions`           | `timeoutMs`          | 0.2.0      |
| `SendOptions`           | `seq`                | 0.4.0      |
| `SendOptions`           | `replace`            | 0.4.0      |
| `SendOptions`           | `traceparent`        | 0.4.0      |
| `SendOptions`           | `effects`            | 0.4.0      |
| `SendOptions`           | `detection`          | 0.4.0      |
| `SendOptions`           | `groupId`            | 0.4.0      |
| `SendOptions`           | `groups`             | unreleased |
| `SendOptions`           | `excludeFrom`        | unreleased |
| `SendOptions`           | `schemaVersion`      | 0.4.0      |
| `SendOptions`           | `dedupeKey`          | 0.4.0      |
| `ShareOptions`          | `expiresInDays`      | unreleased |
| `ShareOptions`          | `expiresAt`          | unreleased |
| `ShareOptions`          | `passcode`           | unreleased |
| `ShareOptions`          | `frameAncestors`     | unreleased |
| `ShareOptions`          | `cacheTtlSeconds`    | unreleased |
| `ShareOptions`          | `approval`           | unreleased |
| `SlotConfig`            | `catalog`            | 0.4.0      |
| `SlotConfig`            | `strategy`           | 0.4.0      |
| `SlotConfig`            | `filters`            | 0.4.0      |
| `SlotConfig`            | `rules`              | 0.4.0      |
| `SlotConfig`            | `limit`              | 0.4.0      |
| `TraitValueOptions`     | `source`             | unreleased |
| `TraitValueOptions`     | `observedAt`         | unreleased |
| `TraitValueOptions`     | `confidence`         | unreleased |
<!-- since:options:end -->
