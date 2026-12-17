# @bivrotha/node

Server-side Node.js client for Bivrotha: consent-gated events, identify with contact tokenisation, profile features, and webhook signing. Zero dependencies; Node 18+ (global `fetch` and Web Crypto). Also runs on Bun, Deno and edge runtimes that provide `fetch` and `crypto.subtle`.

```
npm install @bivrotha/node
```

## Quick start

```ts
import { Bivrotha } from "@bivrotha/node";

const bv = new Bivrotha({
  baseUrl: "https://edge.bivrotha.com",
  apiKey: process.env.BV_SECRET!,          // bvk_...
  propertyId: process.env.BV_PROPERTY!,    // required with a bvk_ key
});

// One client per request, carrying the purposes this visitor granted.
const visitor = bv.withConsent(["analytics"]);
await visitor.track("signup", { plan: "pro" }, { accountId: "u_123" });   // false and nothing sent without consent
await visitor.identify({ accountId: "u_123", contact: { email: "Ada@Example.com" }, traits: { plan: "pro" } });
await visitor.batch([{ event: "page_view", props: { path: "/" } }, { event: "ad_click", purpose: "advertising" }]); // 1: no advertising consent

const features = await bv.features("u_123", ["intent", "affinity:commerce.fashion"], { purpose: "personalization" });
```

## API

| Member | Signature | Returns |
|---|---|---|
| `new Bivrotha(options)` | see below | throws without a credential, or a `bvk_` key without `propertyId` |
| `withConsent` | `(purposes: string[]) => Bivrotha` | a new client sharing nothing mutable |
| `track` | `(event, props, subject?, purpose = "analytics")` | `Promise<boolean>` |
| `batch` | `(events: { event, props?, subject?, purpose? }[])` | `Promise<number>` sent (one request, up to 100) |
| `identify` | `({ accountId?, anonymousId?, contact?, traits? }, purpose?)` | `Promise<boolean>` |
| `features` | `(subject, patterns, { purpose })` | `Promise<{ features: { key, value, computedAt }[] }>` |
| `recommend` | `({ subject?, slot, catalog, limit?, purpose? })` | see known issues |
| `token` | `()` | the bearer token in use |
| `normalizeContact` | `({ email?, phone? })` | lowercased, trimmed email; phone as `+` and digits |
| `signWebhook` | `(secret, body, unixSeconds)` | `t=<ts>,v1=<hex>` header value |
| `verifyWebhook` | `(secret, rawBody, header, { toleranceSec = 300 }?)` | `Promise<boolean>` |
| `BivrothaError` | `status`, `message` | thrown for non-retryable or exhausted failures |

`subject` is `{ accountId?, anonymousId? }`; `anonymousId` becomes `propertyIdScoped`, falling back to `accountId`.

### Options

| Option | Meaning |
|---|---|
| `baseUrl` | `https://edge.bivrotha.com` (required) |
| `apiKey` + `propertyId` | property secret sent as `X-Bivrotha-*` headers (use this) |
| `clientId` + `clientSecret` | OAuth client credentials; see known issues |
| `consent` | granted purposes for a shared client; prefer `withConsent` per request |
| `maxRetries` | default 3 |
| `fetch`, `sleep` | inject for tests or custom transports |

## Webhooks

```ts
app.post("/hooks/bivrotha", express.raw({ type: "application/json" }), async (req, res) => {
  const ok = await verifyWebhook(process.env.BV_WEBHOOK_SECRET!, req.body.toString("utf8"), req.get("x-bivrotha-signature") ?? "");
  res.sendStatus(ok ? 204 : 401);
});
```

Header `X-Bivrotha-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">`; 300-second tolerance. Verify the raw body. Details: [webhooks](https://bivrotha.com/docs/reference/webhooks).

## Performance

Each `track` is one awaited request. On a hot path, do not await it (attach a `.catch`), or collect events and send them with `batch`.

## Rules that apply to every call

- **Authenticate with the property id plus the `bvk_` secret.** They are sent as `X-Bivrotha-Property` and `X-Bivrotha-Secret`. An API key without a property id goes out as a bearer token, which the edge refuses for `bvk_` keys. The client-credentials (OAuth) option posts to the edge in 0.1.x, which does not serve the token endpoint; mint tokens at `https://app.bivrotha.com/api/oauth/token` yourself if you need them.
- **Set the base URL** to `https://edge.bivrotha.com`. There is no default.
- **Consent fails closed.** Nothing is sent until you set the purposes the person granted. A call for a purpose not granted returns false (or 0) and sends nothing. The default purpose is `analytics`; short (`advertising`) and long (`PURPOSE_ADVERTISING`) forms both work.
- **The server must also see consent.** The engine processes an event only when the person has a stored consent receipt and your organization's member policy permits the purpose ([purposes](https://bivrotha.com/docs/concepts/purposes)).
- **Retries**: 429 and 5xx are retried with jittered exponential backoff and the same `Idempotency-Key`. Other failures raise an error carrying the HTTP status and body.
- **Event ids** are generated as UUIDv7.
- **Contacts** (email, phone) are normalised and sent raw over TLS from your server; the engine tokenises them. Never hash them yourself.

## Known issues in 0.1.x

- `recommend` sends `{subject, slot, catalog}`; the edge wants `{subjectId, purpose, candidateIds, seenIds, limit}` and returns `400 bad_request`. Call `POST /v1/recommend` directly ([body](https://bivrotha.com/docs/reference/edge)).
- `features` sends `names=` (the edge reads `keys=`, so you get every feature; filter yourself) and passes the purpose through unchanged. Pass the **short** purpose, for example `personalization`; the long form returns `502`.

See [known issue K4](https://bivrotha.com/docs/known-issues#k4).

## Documentation

- [Express quickstart](https://bivrotha.com/docs/quickstarts/express)
- [Next.js quickstart](https://bivrotha.com/docs/quickstarts/nextjs)
- [Purposes and consent](https://bivrotha.com/docs/concepts/purposes)
- [Edge API reference](https://bivrotha.com/docs/reference/edge)
- [Webhooks](https://bivrotha.com/docs/reference/webhooks)
- [Known issues](https://bivrotha.com/docs/known-issues)
- Changelog: https://bivrotha.com/docs/changelog

## License

Apache-2.0.

This repository is a read-only mirror of the package in the Bivrotha monorepo. Open issues here; changes land upstream and sync automatically.
