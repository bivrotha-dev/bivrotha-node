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

Docs: https://bivrotha.com/docs

This repository is a read-only mirror of the SDK in the Bivrotha monorepo. Open issues here; changes land upstream and sync automatically.
