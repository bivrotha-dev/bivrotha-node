# @bivrotha/node changelog

## 0.2.0 (2026-12-17)

- `baseUrl` defaults to `https://edge.bivrotha.com`; `region` selects `eu`, `uk`, `apac`.
- `track` is queued and sent in batches; `flush()`, `shutdown()`, `pending`. Options `flushAt`, `flushIntervalMs`, `maxQueueSize`.
- `timeoutMs`, `retry` (full jitter, `Retry-After`), `dispatcher` (keep-alive, proxy), `logger`, `onError`, `beforeSend`, `disabled`.
- Typed `Purpose` union; both `analytics` and `PURPOSE_ANALYTICS` accepted; unknown purposes throw.
- Subject identifiers and request context (IP, user agent, locale, page), `consentRef`, `occurredAt`, `eventId`; `forRequest`.
- New calls: `profile`, `preferences.get/set`, `consent.get/set/revoke`, `segments.isMember`, `flag`, `flagDecision`, `flags`, `alias`, `traits`, `group`, `events.get`.
- Local flag evaluation with a cached ruleset, SSE or polling updates, and automatic `$exposure`.
- Remote config (`GET /v1/config`): kill switch, allow/deny, sampling, redaction.
- Typed events (`Bivrotha<Events>`) and runtime validation against a tracking plan.
- `BivrothaError` gains `code`, `fields`, `requestId`, `retryAfter`, `docs`, `retryable`.
- `recommend` sends the edge `RecommendRequest` shape (`subjectId`, `purpose`, `candidateIds`, `seenIds`, `limit`); `slot` and `catalog` are no longer sent (they caused 400s).
- Subpath exports: `/middleware` (Express, Fastify, Next.js), `/testing` (in-memory edge, `expectTracked`), `/admin` (management API).
- `WEBHOOK_SIGNATURE_HEADER`; `verifyWebhook` accepts a missing header.

Breaking: `track` resolves once queued, not once delivered; delivery failures go to `onError`. Use `flushAt: 1` and `await flush()` for the old behaviour.
