# Bivrotha Node SDK

Server-side Node.js client for sending events to Bivrotha.

```
npm install @bivrotha/node
```

Consent is fail-closed: a client sends nothing until it has the purposes the visitor granted.

```js
const bivrotha = new Bivrotha({ baseUrl, propertyId, apiKey });
const visitor = bivrotha.withConsent(["analytics"]); // from the visitor's stored choice
await visitor.track("signed_up", { plan: "free" }, { accountId }); // false if not consented
```

Use the standard event names and money type (`{ amount: "12.30", currency: "EUR" }`) so profiles line up across sites:

```js
await visitor.track("purchase", { order_id: "o1", revenue: { amount: "12.30", currency: "EUR" } }, { accountId });
await visitor.group("store-9", { name: "Acme Cards", plan: "pro" }, { accountId }); // account -> store
await visitor.importEvents([{ event: "purchase", occurredAt: "2026-03-01T12:00:00Z", props: { /* ... */ } }]); // history, up to 395 days
```

Vocabulary, schema modes, PII guard, sampling and imports: docs/events-and-schemas.md.

## Flags, evaluated locally

One rule set per process, kept current over a stream; each decision is an in-process function call.
Needs the property secret (`propertyId` + `apiKey`).

```js
const flags = bivrotha.flags(); // mode: "stream" (default) | "poll" | "manual"
await flags.ready();
const user = { accountId, anonymousId, traits: { plan }, consent: ["personalization", "analytics"] };
flags.variant("checkout_v2", user); // "control" | "b" ...; sticky per account across devices
flags.value("checkout_limits", { maxItems: 10 }, user); // typed: boolean, number, string or JSON
```

Without the `personalization` purpose every flag returns its default and no `$exposure` is sent.
Rule format, operators and experiments: `docs/flags.md` in the Bivrotha repository.


Purposes accept either form (`analytics` or `PURPOSE_ANALYTICS`). Stored consent and revoke:

```js
await bivrotha.setConsent(userId, { grant: ["analytics"], deny: ["advertising"] });
await bivrotha.getConsent(userId); // { found, purposes, receipts }
const r = await bivrotha.revokeConsent(userId, { purposes: ["advertising"] }); // r.effects says what happens next
```

Docs: https://bivrotha.com/docs

This repository is a read-only mirror of the SDK in the Bivrotha monorepo. Open issues here; changes land upstream and sync automatically.
