# @bivrotha/node changelog

## [Unreleased]

### Removed

- **Breaking:** feature flags and experiments. `flag`, `flagValue`, `flagDecision`, `flagSync`, `flags`, `flagsReady`, `flagsDocument`, `flagExposed` (also on `client()`), `FlagStore`, `LocalFlags`, the `flags` client option, `Register["flags"]` and its types, `Admin.flags`, `admin.api.flags` and `admin.api.experiments`, the `flags` profile section and the testing kit's `edge.flags`, `emitFlags` and fixture `flags`.

### Migration

- Evaluate flags and run experiments with Lucida (`@lucida-analytics/node`), using the Bivrotha subject (`accountId`, else `anonymousId`) as `distinct_id`. Remove the `flags` option and every call above before upgrading. Risk flags (`riskFlag`) are unchanged.

## [0.5.0] - 2026-12-22

The deprecation-notice period and the release-candidate week were waived for this pre-1.0 release; see Migration.

### Added

- Request context, `import { withSubject, fromContext, expressContext } from "@bivrotha/node/context"`: bind a request's consent, subject and end-user context once (AsyncLocalStorage) and `fromContext()` returns that client anywhere below.
- Identifier helpers, `@bivrotha/node/identifiers`: `normalizeEmail`, `normalizePhone`, `hashIdentifier` and `scrubPii`, run against the shared vectors.
- Prediction names (PF-90): an entry of `profile.predictions` carries `trait` (`predicted.<model>`, what audiences and flag rules read) and `aspect` (the standard aspect the model fills, or null).
- Computed traits (PF-84, PF-87, PF-88): `Admin.computedTraits.update` takes `net`, `propertyIds`, `sourceNames` and `aspect` (a trait limited to properties and sources, net of refunds, filling a standard aspect); `PutComputedTraitsRequest` types them.
- Flag rules: the local evaluator takes the `known` and `unknown` condition operators (MK-20), matching like `exists` and `not_exists`.
- Referral section (MK-58): `ProfileSection` and the list of section names take `referral`, so `include: ["referral"]` returns who referred the person and what the people they referred did (server credentials only).
- Profile relations (IN-78): `client.relations.set(subject, name, target, { source, expiresAt })` records a directed relation between two people (`referred_by`) with `PUT /v1/profiles/{subject}/relations/{name}` (server credentials; the first relation of a name stays). The signed-envelope field `attribution_id` replaces the envelope's `network_id`, which is still read.
- Risk flags (MK-102): `client.riskFlag(action, key, who, input, opts)` moves a risk flag of a person with the events `risk_flag_set`, `risk_flag_corroborated` and `risk_flag_cleared` (action `set`, `corroborate` or `clear`; `RiskFlagInput` takes `reason`, `ref`, `corroboratedByEventId` and `all`), sent under the purpose security; `riskFlagAttrs` builds the attributes and `RISK_FLAG_EVENTS` maps the actions to the event names. `Admin.profiles.flagKeys` lists, sets and removes the keys' inert setting, and `Admin.identity.relations` relates people who must never merge.
- The current visit (RC-67): `recommend` reads `context.events` for for_you, new_for_you and a re-rank (reason code `session`, source `request_context`, `rules.sessionBlend`). `LookalikeContext` takes `landingCategory`, `landingItemId` and `landingOwner` (RC-98); `LookalikeEvent` types the seven session events with `owner`, `category`, `brand`, `size`, `priceMin` and `priceMax` (RC-99).
- External subjects (MK-65): `Subject.external` (`{ namespace, id, scope? }`, type `ExternalSubject`) sends a person known only by an id of another system, such as a marketplace buyer, as `subject.external`; the profile is `ext:<namespace>[:<group>]:<id>`, metered as `external_profiles` and never billed, shared or looked alike. It stands alone: `accountId` or `anonymousId` beside it throws a `RangeError`.
- Plan options and the cost estimate (OP-51, OP-49): `billing.changePlan(plan, { interval, addons, trial })` prepays a year, holds add-on packs (`events_5m`, `lookups_1m`, `profiles_500k`) or starts the 30-day trial (errors `addons_not_available`, `unknown_addon`, `annual_not_available`, `trial_plan_not_available`, `trial_not_available`, `trial_already_used`); `billing.estimate({ events, profiles, lookups, cleanroomRuns })` prices a month on every plan with no credential and names the cheapest that fits. Types `PlanChangeOptions`, `AddonId`, `EstimateInput`, `PlanEstimate`, `PlanEstimateRow`.
- White-label pages and rebilling (OP-103, OP-104): `Admin.billing.usageExport({ period, groupBy })` and `.usageExportCsv(...)` split an invoice by property, property group, org or `label:<key>` (the amounts add up to the invoice total; types `UsageExport`, `UsageExportRow`), `Admin.senderDomains` (`list`, `add`, `get`, `verify`, `remove`; type `SenderDomain`) sets the domain privacy mail is sent from, and `Admin.embeds` (`create`, `list`, `revoke`; types `DashboardEmbed`, `EmbedOptions`) makes scoped, read-only dashboard embeds for an iframe.
- Billing details and the payment portal (OP-50): `Admin.billing.profile()` reads the details invoices are made out to, `.setProfile(p)` replaces them (the answer says whether they reached the payment provider, `synced`), and `.portal()` returns a one-visit link to the provider's portal (409 `no_billing_account` before the first paid plan). Type `BillingProfile`. Invoices carry `number`, `currency`, `tax`, `billTo`, `poNumber`, `segments`, `documentUrl`, `pdfUrl` and `chargeStatus` (`computed` or `charged`), and `GET /limits` states `billing.charging`.
- Exposure epoch (AJ-83): a flag's `epoch` (raised each time an experiment on it starts or resumes) is part of the exposure memory's key, so a new epoch sends each `$exposure` again.
- Vector spaces (RC-62): `CatalogItemInput.vectors` (vectors per declared client space; `catalog.upsert` sends 200 items per request when any item carries them, under the 8 MB cap) and `recommend` takes the strategy `visually_similar` (reason code `visually_similar`), `vector` (`{ space?, values?, text? }`), `weights.vectors` and `rules.vectorBlend`; the answer's `fallback` may be `no_vector`.
- Touch events (MK-53): `client.touch(type, id, { campaign, meta })` records a touch of a declared touch type (a partner, a referral or affiliate code, a creator link) that attribution credits for the type's lookback; `touchAttrs` builds the attributes and `TOUCH_ID_MAX` (256) is the longest id.
- Retract and revise (MK-68, MK-67): `events.retract(id, { replacedBy, reason })` and `events.retractMany(ids)` take events out of every report; `SendOptions.revision` sends a corrected version of an event under the same `eventId`; receipts can say `revised` and `retracted`.
- Audience membership (AJ-18, AJ-19, AJ-28): `segments.isMember` reads GET /v1/audiences/{id}/members/{subject} (the answer carries `enteredAt` beside `since`; the segments path is deprecated until 2027-12-31), `segments.checkMembers(audienceId, subjects)` checks any number of subjects in calls of up to 1,000, and `Admin.audiences` gets `memberCheck`, `export`, `startExport`, `listExports`, `getExport`, `waitExport` and `downloadExport`.
- Suppression lists (AJ-27): `SuppressionChannel` and `SuppressionAddedEvent` type the channels and the body of the suppression_added webhook.
- Bound public links and group analytics: `shares.create` takes `bind`, `kMin` and `label` (a link fixed to a group, a property or a touch, with a floor of at least 5 people); `shares.forTarget` lists a report's or dashboard's live links, `shares.revoke(kind, id, shareId)` revokes one, `shares.batch` mints up to 1000 at once; `analyticsSettings.get` / `.set` read and change the smallest group-scoped cohort; `analyticsRead(route, { filter, touchType, touchId })` sends the repeatable `filter` parameter and the attribution touch. The Admin client sends a list in a query as a repeated parameter.
- Interest settings (PF-33, PF-34, PF-37, PF-106, PF-36): `Admin.interests.settings.get()` / `.set(patch)` (`InterestSettings`, `InterestSettingsPatch`, `InterestAttribute`, `AfterPurchaseRule`), `interestAttributes` on a property, `profiles.changeSettings.set({interestRules, scoreDeltas, kindsDisabled})`, and the profile read option `networkRecency` with `recency`, `halfLifeDays`, `belowThresholdAt` on each interest and `suppressedInterests`.
- Bulk consent and the consent proof (CS-20, CS-17): `consent.setBatch(rows)` / `setConsentBatch(rows)` writes any iterable of consent rows through `POST /v1/consent/batch`, 1,000 to a request, sends rows refused because the queue was down or the rate limit applied again and returns every other refusal with the row's position (`ConsentBatchRow`, `ConsentBatchResult`, `consentChunks`); `consent.lookup(subjects)` / `lookupConsent(subjects)` reads many people in order; `Admin.proofConsentSubject(subject, { propertyId })` returns the signed consent proof and `verifyConsentProof(proof, jwks)` checks it offline (`ConsentProof`).

- Paging and blending (RC-50, RC-58): `recommend` takes `paging`, `cursor` and `mix` (`RecommendMixEntry`), the answer carries `nextCursor` and `mix` (`RecommendMixServed`) and each item its `strategy`; `recommendPages(req)` yields every page of one ranked list (up to 1000 items) by following `nextCursor`. An expired list is a 410 `cursor_expired`.

- `RecommendRequest.filters` takes `interactedOnly`, `seenWithinDays` and `purchasedWithinDays`, and a recommend reason carries `interaction` (`offered`, `saved` or `viewed`) on `back_in_stock` and `price_dropped` (RC-59).
- Recommendation links (RC-91): `recommend({ links })` (`true` or `RecommendLinks`: `onUnavailable`, `fallbackUrl`, `ttlDays`, `image`) answers every item with a `clickUrl` and an `imageUrl` that record the click and go to the item, or to a similar one when it has sold, and the answer with `links.expiresAt`. For emails and messages; server credentials only. A call with `links` is always a POST (never the shared cached GET).
- Scores and change rules (AJ-64, AJ-65): `Admin.predictions.scores.list(name, {sort, minScore, minPercentile})` and `.history(name, subject)` page every score of a model and one person's history; each score names its `modelVersion`. `Admin.profiles.changeSettings.get()` and `.set({models: {<model>: {scoreDelta, bands}}})` set the per-model `score_moved` rules.
- `client({ subject, consent, context? })` (DX-44): a `BivrothaClient`, the contract the browser and React Native clients share, bound to one visitor, so a hook or helper written for those runs on the server: `flag(key)`, `flagValue`, `features`, `recommend`, `track`, `identify({ accountId }, traits)`, `group`, `alias`, `setConsent(purposes)` (rebinds the same object), `consentState()`, `flush()`. The subject-per-call methods are unchanged. Type `BivrothaClient`.
- Audience membership causes (AJ-30): `MembershipCause`, `MembershipEvent` and `AudienceMembershipEvent` type the body of audience_entered / audience_exited webhooks (`cause`, `event_id`, `event`, `profile.traits`), and a change of the feed carries `detail.cause` and `detail.eventId`.
- Aspect mappings (PF-52): `Admin.aspects.suggest({ fields | event, limit })` proposes the standard aspects for your own fields, and `aspects.mappings`, `.setMapping` and `.deleteMapping` store which aspect a field of your events is, with a `valueMap` and a source `unit`. Types `AspectSuggestRequest`, `AspectSuggestion`, `AspectCandidate`, `AspectMappingInput`, `AspectMapping`.
- Large analytics queries and public link options (AJ-102, AJ-105): `Admin.analyticsJobs.start(body, { format })` queues a query as a job, `.get`, `.list`, `.remove`, `.wait(id)` and `.download(job)` follow it to the gzip file; `Admin.analyticsQuery.page(body)` and `.pages(body)` follow `nextCursor`; `ShareOptions` takes `expiresAt`, `frameAncestors` and `cacheTtlSeconds`. Types `AnalyticsJob`, `AnalyticsPage`.
- Status host (OP-68): the `statusUrl` option (default `BIVROTHA_STATUS_URL`) sends the public `admin.status` reads to the status host, which runs apart from the service and answers while it is down; those calls carry no token and no org. New `admin.status.summary()` and `admin.status.incidents({ days, kind, component, region })`; `probes`, `sloHistory` and `maintenance` use the status host too. Type `StatusSummary`; `ENV_NAMES` lists `STATUS_URL`.
- Why a value is missing, and how a score adds up (PF-100, PF-101, PF-103): `whyNot(subject, key, {purpose})` lists every reason a key has no value (consent, held_out, disabled_aspect, quarantined, type_rejected, decayed, below_threshold, never_observed; `ProfileWhyNot`); `profile(subject, {explain: true, keys: ["interest.<node>"], explainAfter, explainLimit})` pages the evidence of one interest next to `explainMath`; `explainLocale` adds `reasonText` and `reasonKind` to each explained value.
- Bulk traits (EV-75): `traitsBatch(rows, opts)` writes traits for many accounts through `POST /v1/traits/batch`, 1000 rows per request with its own Idempotency-Key, and adds up the counters (`TraitRow`, `TraitsBatchOptions`). Property scope (EV-76): the trait options take `scope: "property"` (`TraitScope`), and `profile(subject, { property: "self" | id })` reads each trait as that property holds it; every trait in the document names the property its value came from in `propertyId`.
- `Surface` is any word of 1 to 32 characters (a-z, 0-9, `_`, `-`); `RecommendRequest.surface` names where the answer is shown (MK-86).
- `aspects.proposals.{create,get,all,withdraw}` (PF-48): propose a change to the standard aspect map (a new aspect, new enum values, a merge or a relation) and read the reviewer's answer; `aspects.question(keys, locale)` (PF-57): the public question descriptors that ask for aspects. Types `AspectProposalInput`, `AspectProposal`, `AspectQuestion`.
- `Admin.profiles.exportProfiles({updatedAfter, audience, include, source, class, pageSize})` (PF-110, PF-109): an async iterator over `GET /profiles/export` that follows the cursors; read `asOf` after the loop and pass it as the next run's `updatedAfter` (types `ExportProfilesOptions`, `ExportedProfile`, `ProfileExport`).
- Late events (EV-25): `Receipt` and `EventFate` carry `ageSeconds`, `late` and `skipped` (what the
  property's late-event rule kept the event out of: `journeys`, `destinations`). The admin event
  policy takes `lateEvents.journeysMaxAgeSeconds` and `lateEvents.destinationsMaxAgeSeconds`.
- Public links and range deletes (CS-74, CS-73): `Admin.shares.list`, `.create(kind, id, { expiresInDays, passcode, approval })`, `.revoke` and `.revokeAll` (a link now expires, default 90 days, and can carry a passcode; creating one needs `data.export`), and `Admin.events.delete(query, { approval })` with `confirm` (the count of a dry run, needed for a range of at most 31 days). Types `PublicLink`, `CreatedPublicLink`, `ShareOptions`, `DeleteEventsQuery`.

- Consent notice versions and consent age (CS-18, CS-19): `ConsentState.reconsent` and `pendingNotice`, and `expired`, `expiredAt`, `expiresAt`, `expiresInDays`, `reconsent` and `pendingNotice` on `ConsentPurposeState`.
- Erasure forwarding (CS-48): the webhook types `subject_erased` and `subject_suppressed` (body
  `{request_id, subject_ref, erased_at}`; an endpoint that keeps legacy names receives them as
  `rights.deleted`), and `DsrEvidence.body.evidence.recipients` typed as `DsrRecipient[]`: every
  destination, warehouse export, webhook endpoint and partner the person's data went to, the action
  taken for it (`vendor_delete_api`, `subject_erased_event`, `tombstone_row`, `signed_tombstone`,
  `none`) and its status.
- `admin.api.<group>.<method>(args)` (DX-42): the whole management API, typed from the OpenAPI document,
  by stable names (`admin.api.sources.stats({ path: { id } })`). The names are the document's
  `x-sdk-name`, pinned in `scripts/admin-names.json` so a tidied path never renames a method; `adminApi`,
  `ADMIN_API_NAMES` and `AdminApi` come from `@bivrotha/node/admin-gen`. The hand-written groups
  (`admin.keys`, ...) keep their signatures. `gen-admin.mjs --check` fails, printing both names, when a
  pinned name would change.
- List envelope (DX-87): the list calls of `Admin` (`flags.list`, `keys.list`, `properties.list`, `callAdmin` for every GET and the other `list` helpers) send `Accept: application/vnd.bivrotha.list+json` and read every page of the `{items, total, nextCursor}` answer by following `nextCursor` (a `limit` or `cursor` in the query keeps it to one page); a server that answers the array is read as before. In `admin.gen.ts` a list operation's response type is its envelope.
- Durable queue (DX-38): the `queueStore` option and the `QueueStore` interface (`push`, `take`, optional `size`), and `onDrop(events, reason, err?)` (`queue_full`, `send_failed`, `shutdown`; type `DropReason`). A batch that failed for a transient reason (network error, 408, 429, 5xx after the retries) goes to the store and is replayed when the client is built and after each good flush, with the same `eventId`s; a 4xx the edge will never accept goes to `onDrop`. `shutdown()` pushes what is left. `@bivrotha/node/queue-file` exports `fileQueueStore({ dir, maxBytes = 50 MB })` (`bivrotha-outbox.jsonl`, the Go SDK's file and format) and `@bivrotha/node/queue-redis` exports `redisQueueStore(client, { key, maxLen })` for any client with `rpush`, `lpop(key, count)` and `llen`; neither adds a dependency. The support matrix's offline queue cell is now Y for Node.
- `@bivrotha/node/fastify` (DX-39): `bivrothaFastify` (default and named export), a typed Fastify plugin that declares `request.bivrotha` as the new exported type `RequestClient`. A subpath of its own so Express and Next.js projects without Fastify are unaffected. `fastify` is an optional peer dependency (`>=4.0.0 <6`); the tests run against Fastify 4 and 5. `middleware.fastify` is unchanged and stays untyped.
- Test kit (DX-40, still `@bivrotha/node/testing`, not a separate package): `MemoryEdge` has a fixture for every edge route (`recommendations`, `lookalike`, `lookalikeScore`, `features`, `preferences` with `preferenceHistory`, `consent`, `eventFates`, `groups`, `messages`, `predictionScores`, `changes` with `emitChange`, `emitFlags`), the change and flag streams, and `fixtureRoutes()`; `memoryAdmin()` answers the management API by operationId, template or path (`404 no_fixture` otherwise); `matchers` (`toHaveTracked`, `toHaveCalled`, `toHaveRecommended`) for `expect.extend` in vitest and jest with types in `@bivrotha/node/testing/vitest` and `/jest`; `webhookDelivery(type, data?, { secret, at?, deliveryId? })` builds a signed delivery from the generated sample of any webhook type.
- Flags level 4: `prerequisites` (flags that must serve a listed variant to the same person before a flag's rules run) and `exclusion` (the range of an exclusion group a flag owns). The local evaluator reads the other flags of the document, records no exposure for a prerequisite, and serves the default when one is not met or a flag is outside its range. `evaluateWith(flag, ctx, flags)` takes the flag set, `evaluateIn(flags, key, ctx)` evaluates by key; `FLAGS_SDK_LEVEL` is 4, so a flag marked `min_sdk` 4 is served only by this release. Types `Prerequisite`, `Exclusion`, `FlagSet`; `MAX_PREREQUISITE_DEPTH`.
- Flag usage (AJ-75): the client counts the variants it serves (`flag`, `flagSync`, `flags`) and sends the counts, with no subject and no attribute, to `POST /v1/flags/usage` at most once a minute and on `shutdown()`; `flags: { usage: false }` turns it off (`LocalFlags`: `usage: false`). Exports `FlagUsage`, `FLAGS_USAGE_FLUSH_MS`, `FLAGS_USAGE_MAX_ROWS`. `createTestClient` leaves it off unless `flags: { usage: true }`.
- `testData.clear()` (DX-93): deletes the property's test lane, the profiles, events, audience
  memberships and journey instances that test-mode events created (`DELETE /v1/test-data`). Test
  events now run through the real pipeline under reserved `bvtest:` ids; type `TestDataCleared`.
- Version guidance: after the remote config loads the SDK compares its version with `sdkVersions["bivrotha-node"]` and logs one `sdk_below_min_supported` warning or one `sdk_update_recommended` line per process (`logger.warn` / `logger.info`, else the console); sending is never stopped. `bv.sdkStatus()` returns `{ name, version, status, minSupported, recommended }`. `RemoteConfig.sdkVersions`; type `SdkStatus`; `Logger.info`.
- Limits (OP-59, OP-62): `Admin.limits.get(orgId)` (the rate limits the org is held to, its plan's or an operator's override, and every resource-count limit with current use), `Admin.limits.requestIncrease` and `Admin.limits.increaseRequests`; a create past a plan's limit throws `PlanLimitReachedError` (`402 plan_limit_reached`: `resource`, `limit`, `used`, `plan`, `upgradeUrl`). New types `OrgLimits` and `LimitIncreaseRequest`.
- Flags level 3: `FlagUser.groups` (`{ store: "s_9" }`) for `bucket_by: "group:<kind>"` (a person without a group of the kind gets the default and no exposure; the `$exposure` event carries `group_kind` and `group_id`; `flags.resolve` fills the groups from the profile), the operators `semver_gte`, `semver_lt`, `semver_eq`, `before` and `after`, and `min_sdk`: a flag above `FLAGS_SDK_LEVEL` (3) serves its default and is reported once through `onError`. `parseSemver` is exported.
- `WrongRegionError` (CS-56): a `421 wrong_region` answer (code `wrong_region`, `region`, `edgeRegion`, `endpoint`; never retried). The client that met it stops: the flusher and queue are dropped, flag polling stops, `onError` is called once, and every later edge call throws the same error without a request until you build a new client. `client.halted` is that error. The SDK never follows `endpoint`; set `region`.
- `events.replace(eventId, event, props, subject, options)` and the `replace` send option (EV-101): correct a
  stored event in place under the same id (`POST /v1/events?replace=1`). Needs a server key with the
  `events:correct` scope (`full` covers it); a public key gets `ServerOnlyError`. The receipt status is
  `replaced`; sending the same correction again changes nothing. A browser or mobile SDK holds only a
  public key, so it has no replace call.
- `scores(name, subjects)` (up to 1,000 subjects, answered in request order: `status`, `reason`, `band`, `percentile`) and `Admin.predictions.scores.get(name, subject, {history, limit})` / `.lookup(name, subjects)`; types `ScoreLookup`, `ScoreEntry`, `ScoreReason`.
- Flags: `bv.flagSync(key, subject, opts)` reads a flag from the rule set in memory (no await, no
  request; the fallback until `await bv.flagsReady()`, and without the personalization purpose),
  `bv.flagsReady()` and `bv.flagsDocument()` (the `GET /v1/flags` body, for `bootstrap`). New type
  `FlagsDocument`, `FlagStore.peek()`. `flags-stream` is a Node feature of the support matrix.
- Instrumentation (DX-37): options `onRequest`, `onResponse` (once per attempt), `onCall` (once per
  call, after the last attempt: `{ op, attempts, status, durationMs, requestId, idempotencyKey, ok }`),
  `tracer` (an OpenTelemetry-shaped tracer: one `bivrotha.<op>` span per call, its `traceparent` sent
  on every attempt) and `traceparent()`. `op` is the route's name (`opOf(method, path)`), `oauth.token`
  for the token call and the operationId on `Admin` (`adminOpOf(method, path)`, generated). Types
  `RequestInfo`, `ResponseInfo`, `CallInfo`, `Tracer`. The test kit's `edge.requests` records headers and
  the memory edge echoes `X-Request-Id`.
- Request ids (DX-92): every attempt sends `X-Request-Id` (option `requestId`, default a UUIDv7);
  `BivrothaError.requestId` also names the id that was sent when there was no answer.
- `limits()` (`GET /v1/limits` with the client's own credential, read once): the edge's limits (`rate.scopes`, `serverBatch`, `import`, `lookalike`, `ids`) and a `credential` block with this key's scopes, event policy (`oversize`) and live rate-bucket state. New type `EdgeLimits`.
- Server batches: `flushAt` up to 1000 (kept to `serverBatch.maxEvents` of the edge, 100 when it says none), batch bodies over 1 KiB gzipped (`compress: false` turns it off) and a flush split by bytes so no request passes `serverBatch.maxBodyBytes`. New export `splitByBytes`.
- `recommend()` without a `subject` (and with options a query can carry) is `GET /v1/recommend`: the answer is the same for everyone. The client keeps up to 100 answers for the `max-age` the edge sends and revalidates with `If-None-Match`, so a cached answer carries the same `recId`. Option `recommendCache: false` asks the edge every time. Requests with a subject, context, candidates, seenIds, rules, weights, a purpose or `personalWeight` stay `POST`.
- Admin: `sensitiveTerms` (`GET /consent/sensitive-terms`), `checkSensitivity` (`POST /events/sensitivity-check`, nothing stored) and `schemaSettings.put` with `subjectMatter` (fields that describe an item, not the person).
- `Admin.destinations.dataFlow`, `dataFlowReport` and `dataFlowText` (the per-destination data-flow
  record: events per purpose with receipts, per country and per field name, with the vendor and
  its role; `csv` or `md` as text) and `Admin.destinations.connectSession` (a hosted, single-use
  link where a group's tenant creates its own destination). `create` takes `groupId` and
  `groupMatch`; `list` takes `filter[groupId]`. New type `FlowQuery`.
- Audience condition `{ type: "milestone", key, op, value? }` (MK-18): the person reached the milestone, or when. The `milestones` section of the profile document (`include=milestones`).
- `interactive: false` send option (MK-22): the event is not the customer acting (a billing sync, a scheduled job). With no actor it is stored with actor.kind automation. `Receipt.class` (`agent`) and `Receipt.interactive`; `RecommendRequest.actor` (MK-85): an agent caller gets no recently viewed items.
- Admin: `aspects.custom.all`, `get`, `create`, `put`, `update` and `delete` for the org's own aspects `x.<name>` (`/aspects/custom`); `aspects.list` takes `origin` (`standard` or `org`). New types `CustomAspect` and `CustomAspectInput`.
- `Admin.aspects.search(q, { domain, sensitivity, limit })`: ranked search over the standard aspect map, each hit with `score` and `reason` (types `AspectSearchResult`, `AspectSearchHit`, `AspectSearchQuery`). `AspectQuery` gains `type`, `sources`, `purposes`, `pii`, `explicitConsent`, `overridden`, `enabled`, `fields`, `relations` and `sort`; `domain` and `sensitivity` take a list.
- `preferences.add(subject, key, entries, {ttlDays})`, `preferences.remove` and `preferences.hiddenItems(subject, {cursor, limit})` (PF-73, PF-75); `Profile.preferences[key].entries` carries each list entry's weight, expiry and note. Types `PreferenceEntry`, `TruncatedWarning`, `HiddenItemsPage`.
- `Admin.profiles.at(subject, at, options)` and `Admin.profiles.lookupAt(subjects, at, options)` (PF-14): a profile as it was at a past time (`GET /profiles?at=`, `POST /profiles/lookup` with `at`); `profileAtParam` and `ProfileAtOptions`. The document carries `at`, `asOf` and `historical`.
- Admin: `orgs.get`, `orgs.update` (with `contacts`), `orgs.confirmContacts` and `notices.list`; types `Org`, `OrgContacts` and `OrgNotice`.
- `Admin.versions.list`, `get` and `revert` and `Admin.audit.revert`: the version history of
  configurable resources (`GET /versions/{kind}/{name}[/{n}]`, `POST .../revert`,
  `POST /audit/{seq}/revert`). `revert` takes `approval` (`x-config-approval`) and
  `confirmEnvironment` (`x-confirm-environment`). New types `ConfigVersion`, `Reverted`,
  `RevertOptions`.
- Rate limits: a `429 rate_limited` is a `RateLimitError` with `scope` (the bucket that refused), `limit`, `burst`, `retryAfterMs` and `rateLimit` (the `RateLimit-*` headers); the retry waits `retryAfterMs`. `bv.rateLimit` is `{ limit, remaining, resetSeconds, scope }` from the last answer. New exports `RateLimitError`, `RateLimitInfo`.
- `excludeFrom` send option and `events.exclude(eventId, excludeFrom)` (MK-104): keep an event out of
  popularity, co_purchase, reputation, lookalike_outcomes or predictions, at send time or later
  (PATCH /v1/events/{id}). `EventFate.excludeFrom` reads it back. New types `ExcludeFrom`,
  `EventExcluded`.
- `aliasBatch(pairs, { dryRun })` (`POST /v1/alias/batch`): up to 1000 pairs per request (longer lists are chunked), one row per pair with a status (merged, linked, noop, denied, conflict, frozen, invalid), `observedAt` per pair for back-filling history, and the counts.
- `AliasConflictError`: a 409 `identity_conflict` or `identity_frozen` from alias carries `details` (`conflictId`, `reason`, `accounts`, `profiles`, or `profileId`, `keys`, `cap`).
- Limits (DX-89): `bv.limits` is `{ rateLimit?, quota? }` from the last answer; `quota` is `{ limit, remaining, resetAt }` from the `Bivrotha-Quota-*` headers a server credential receives (new export `QuotaInfo`, `parseQuota`). `importEvents` and `aliasBatch` wait for `RateLimit-Reset` (at most a minute) between their requests when `RateLimit-Remaining` is 0. `alias`, `aliasBatch` and `visitorToken` send an `Idempotency-Key` (the same on every retry of the call), as `importEvents` and the consent calls already did; a retried call gets the stored answer (`Idempotent-Replayed: true`).
- Change feed expiry (PF-108): `changes()` throws `CursorExpiredError` (410 `cursor_expired`, with `resyncFrom` and `retentionDays`) for a cursor older than the 7 days the feed keeps, and its answer carries `oldestAvailable`. `changeStream()` throws it too, unless `onExpired: "resync"` is set: the stream then continues from `resyncFrom.after` and yields one `ChangeGap` (`{kind: "gap", from, to, at}`) where the changes were lost. New types `ChangeGap`, `ChangeStreamParams`, `ResyncFrom`.

### Deprecated

- `LocalFlags`, `LocalFlagsOptions` and `FlagsTransport` are `@deprecated`: use the client methods
  `flag`, `flagValue`, `flagDecision` and `flags` (`new Bivrotha({ flags: { stream: true } })`). They
  are removed in 0.7.0, not before 2027-03-31 (BV-DEP-0009 to BV-DEP-0011, docs/deprecation-policy.md).

### Changed

- `recommend()` follows one rule for failures (RC-79). One attempt, never retried (the client's `retry` does not apply), its own timeout (the call's `timeoutMs` 20 to 60000, else the new option `recommendTimeoutMs`, default 1000 ms). A 429, a 5xx, a timeout and a network error no longer throw: the call resolves `{ items: [], fallback: "unavailable", personalized: false, error: { status, code } }` and the failure goes to `onError` (op `recommend`). A 400, 401, 403, 404, 413 and 421 still throw. `throwOnError: true` (client option or per call) restores throwing. The request carries `timeoutMs` 50 ms shorter than the SDK's own, and a call that sets `timeoutMs` is a POST. `RecommendResponse.fallback` gains `unavailable` and `error`. Behaviour change: a caller that relied on the exception for an outage sets `throwOnError`.

- `alias()` is gated on personalization consent by default (it was analytics), matching what the engine checks. Without it nothing is sent and the call resolves `null`. An explicit purpose argument is still accepted; the docs stop showing it. Callers that granted only analytics must grant personalization to alias.
- `Register`: a generated file (`bivrotha generate --live --format ts-augment
  --register=@bivrotha/node`, `bivrotha generate flags`) types `new Bivrotha()` with no type
  parameter: `track` event names and properties, `flag` keys and variants, `flagValue` keys and
  value types. New types `Register`, `RegisteredEvents`, `RegisteredFlags`, `FlagKey`,
  `FlagVariant`, `FlagValue`. Without the file nothing changes.
- Events: `events.list(opts)` (filters `status`, `subject`, `eventName`, `reason`, `source`, `from`,
  `to`, `cursor`, `limit`; returns `nextCursor`), `events.iterate(opts)` (async generator over every
  page) and `events.fates(ids)` (`POST /v1/events/fates`, chunks of 1000). `EventFate` gains
  `source`, `lane`, `purposes`, `warnings`, `late`, `processedAt`, `storedAt`, `duplicateOf`.
- Source maps (linked, with sources) for every `.js` file in the package.
- Docs: the package is ESM only and needs Node 20.3 or later. CommonJS callers use
  `await import("@bivrotha/node")`, or `require()` on Node 22 and later.
- `profile(subject, { include: ["freshness"] })` (PF-8): the `freshness` section says when each part of the
  profile was last computed and when the next prediction and audience run is due. New type
  `ProfileFreshness`, and `"freshness"` in `ProfileSection` and `PROFILE_SECTIONS`. Interest scores in a
  profile are decayed to the moment of the read, and an aspect trait carries `confidence` and `method`.

### Changed

- The middleware reads `bvr_consent` and `bvr_aid` by default (what the browser SDK writes). When `consentCookie` / `anonymousIdCookie` are not set, the old names `bv_consent` / `bv_aid` are still read if the new one is absent; the new names win when both are present.
- Warns once when the API key does not start with `bvk_` (`expected a bvk_ secret key`). The key is never printed.
- `new Admin({ token })` throws `BivrothaError` with code `not_a_management_token` when the token starts with `bvk_` or `bvp_`.
- Feature-key examples use `features(["affinity:*", "intent"])` and a result like `{ "affinity:commerce.fashion": 0.7, intent: 2 }` instead of `interest.*`, which the edge never served. Glob rule: `*` matches any run of characters, including `/`, `.` and `:`.

### Deprecated

- `ProfileChange.value` (use `after`, BV-DEP-0012), `detail.segmentId` (use `audienceId`, BV-DEP-0013), and
  `WebhookChange.change_id` / `subject_ref` (use `id` / `subject`, BV-DEP-0014, BV-DEP-0015). The
  fields still arrive; they are removable from 0.7.0 and not before 2027-03-19.

### Migration

- `recommend()` no longer throws on 429, 5xx, timeout or network error: check `fallback === "unavailable"`, or set `throwOnError: true` to keep the exception.
- Callers of `alias()` that granted only analytics must grant personalization, or pass the purpose explicitly.
- The management token must be a management token: a `bvk_` or `bvp_` value is now refused with `not_a_management_token`.
- A new one-time warning appears if the API key does not start with `bvk_`; use a secret key to silence it.
- If you read feature keys by `interest.*`, use `affinity:*` (the edge never served `interest.*`).

## [0.4.0] - 2026-12-18

### Added

- Admin: `aspects.list/all/get/domains/setOverride/clearOverride`, `paginate(path, query)` (async
  generator over any keyset-paged list, items|rows|members|nodes, until nextCursor is null) and
  `vocabulary.install({ version, merge })`. `billing.get()` is typed with `devLookups`.
- Typed errors from `BivrothaError.from` (edge and Admin): `PlanUpgradeRequiredError` (402;
  `requiredPlan`, `feature`), `InvalidCursorError` (code `invalid_cursor`), `ServerOnlyError` (403).
- Runs the new conformance sections: lookalike typed 403, `recommend`, `management`.
- Lookalikes: `lookalike(context, options)` (`POST /v1/lookalike`) and `lookalikeScore(seed)`
  (`POST /v1/lookalike/score`). Answers are aggregates over at least 50 neighbours; see
  docs/lookalikes.md. Scoring a known user (`accountId`/`userId`) needs a server secret key.

## [0.3.0] - 2026-12-18

- `new Bivrotha()` and `new Admin()` read `BIVROTHA_EDGE_URL`, `BIVROTHA_API_KEY`,
  `BIVROTHA_PROPERTY_ID`, `BIVROTHA_API_URL`, `BIVROTHA_TOKEN` and `BIVROTHA_ORG` when unset
  (`NET_*` still work); `envDefault(name)` and `withEnvDefaults(options)` are exported.
- Breaking: `alias()` calls `POST /v1/alias` and resolves `{ profileId, merged, accountWasKnown,
  eventsMoved }` (`AliasResult`), or `null` without consent; it used to post to `/v1/identify`.
- Fix: `events.get()` is typed as the edge answers, `{ event: EventFate, clientId?, requestId }`
  (it was typed `{ eventId, status }`, so `.status` read undefined). `events.list()` uses `EventFate`.
- `catalog.upsert(items, { catalog, mode })` on the edge client: writes recommendation catalog items with the server key (`managementUrl`, chunks of 1000).
- Admin: `sources`, `destinations`, `journeys`, `predictions`, `connectors`, `transformations`, `consentSettings`, `sdkConfig`.
- `@bivrotha/node/admin-gen`: the generated client (`callAdmin`), checked against the app document by the monorepo gate.
- CI runs the suite on Node 22 and 24 (vitest 5 needs 22.12+), and a smoke test on Node 20.3, Bun,
  Deno, workerd (Miniflare 3) and edge-runtime 5; all pass as of 2026-12-18.
- `changeStream({ after, subject, signal })`: async iterator over `GET /v1/profiles/changes/stream`,
  reconnecting from the last change id with backoff.
- Deno without `--allow-env` no longer throws reading `NODE_ENV`.
- Admin: audience `definition` is typed (`AudienceDefinition`, `AudienceNode`, `AudiencePredicate`).
- `scripts/gen-admin.mjs` (`npm run gen:admin`) generates `src/admin.gen.ts` from the app OpenAPI document: schema types, `ADMIN_OPERATIONS` and a typed `callAdmin`.
- Runs the shared server conformance tests (`conformance.json`).

## 0.2.0 (2026-12-17)

- `baseUrl` defaults to `https://edge.bivrotha.com`; `region` selects `eu`, `uk`, `apac`.
- `track` is queued and sent in batches; `flush()`, `shutdown()`, `pending`. Options `flushAt`, `flushIntervalMs`, `maxQueueSize`.
- `timeoutMs`, `retry` (full jitter, `Retry-After`), `dispatcher` (keep-alive, proxy), `logger`, `onError`, `beforeSend`, `disabled`.
- Typed `Purpose` union; both `analytics` and `PURPOSE_ANALYTICS` accepted; unknown purposes throw.
- Subject identifiers and request context (IP, user agent, locale, page), `consentRef`, `occurredAt`, `eventId`; `forRequest`.
- New calls: `profile`, `preferences.get/set`, `consent.get/set/revoke`, `segments.isMember`, `flag`, `flagDecision`, `flags`, `alias`, `traits`, `group`, `events.get`.
- Local flag evaluation with a cached ruleset, SSE or polling updates, and automatic `$exposure`.
- Remote config (`GET /v1/sdk-config`, the browser document): `enabled: false` kill switch, `disabledEvents`/`allowEvents`/`denyEvents` globs, `sampling.default`/`sampling.events`, `redact`.
- Client-credentials tokens default to `https://app.bivrotha.com/api/oauth/token` (the edge has no token endpoint).
- Admin: `properties.get/update`, `audiences.get`, `flags.kill`; `schemas.get/delete` use `/schemas/{event}`.
- Typed events (`Bivrotha<Events>`) and runtime validation against a tracking plan.
- `BivrothaError` gains `code`, `fields`, `requestId`, `retryAfter`, `docs`, `retryable`.
- `recommend` sends the edge `RecommendRequest` shape (`subjectId`, `purpose`, `candidateIds`, `seenIds`, `limit`); `slot` and `catalog` are no longer sent (they caused 400s).
- Subpath exports: `/middleware` (Express, Fastify, Next.js), `/testing` (in-memory edge, `expectTracked`), `/admin` (management API).
- `WEBHOOK_SIGNATURE_HEADER`; `verifyWebhook` accepts a missing header.

Breaking: `track` resolves once queued, not once delivered; delivery failures go to `onError`. Use `flushAt: 1` and `await flush()` for the old behaviour.
