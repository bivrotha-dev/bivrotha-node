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

Purposes accept either form (`analytics` or `PURPOSE_ANALYTICS`). Stored consent and revoke:

```js
await bivrotha.setConsent(userId, { grant: ["analytics"], deny: ["advertising"] });
await bivrotha.getConsent(userId); // { found, purposes, receipts }
const r = await bivrotha.revokeConsent(userId, { purposes: ["advertising"] }); // r.effects says what happens next
```

Docs: https://bivrotha.com/docs

This repository is a read-only mirror of the SDK in the Bivrotha monorepo. Open issues here; changes land upstream and sync automatically.
