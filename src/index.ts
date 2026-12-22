import type { BivrothaClient } from "./client.gen.js";
import {
  admits,
  type RemoteConfig,
  redact,
  type SdkStatus,
  sdkStatusOf,
  sdkVersionNotice,
} from "./config.js";
import {
  type ConsentBatchOptions,
  type ConsentBatchResult,
  type ConsentBatchRow,
  type ConsentLookupResult,
  lookupConsentChunked,
  sendConsentBatch,
} from "./consent-batch.js";
import { type ConsentSigner, signConsent } from "./consent-sign.js";
import { applied, type ConsentScope, type ConsentWait, waitQuery } from "./consent-wait.js";
import {
  ABORT_MARGIN_MS,
  checkTimeoutMs,
  type ReadMeta,
  type ServerTiming,
  withReadMeta,
  withTimeoutMs,
} from "./deadline.js";
import { warnDeprecated } from "./deprecation.js";
import type {
  Profile as EdgeProfile,
  LookalikeResponse,
  LookalikeScoreOk,
  LookalikeScoreResponse,
  Preferences,
  PreferencesCleared,
  ProfileWhyNot,
} from "./edge-types.gen.js";
import { envDefault, envTest } from "./env.js";
import {
  AliasConflictError,
  type AliasConflictInfo,
  BivrothaError,
  CursorExpiredError,
  type FieldError,
  type Fix,
  InvalidCursorError,
  type NoticeInfo,
  PlanLimitReachedError,
  PlanUpgradeRequiredError,
  parseNotice,
  parseQuota,
  parseRateLimit,
  QuotaExceededError,
  type QuotaInfo,
  RateLimitError,
  type RateLimitInfo,
  type ResyncFrom,
  ServerOnlyError,
  WrongRegionError,
} from "./errors.js";
import { eventIdFrom, importEventId } from "./event-id.js";
import {
  type Decision,
  evaluateWith,
  type Flag,
  FlagStore,
  type FlagsDocument,
  FlagUsage,
  SSEParser,
} from "./flags.js";
import { type Call, Instrument, type InstrumentOptions, opOf } from "./instrument.js";
import { preferenceKeysParam } from "./preference-keys.js";
import {
  type GroupListFilter,
  groupListQuery,
  type NextQuestions,
  type NextQuestionsOptions,
  nextQuestionsParams,
  type ProfileCompleteness,
  type ProfileFreshness,
  type SectionOptions,
  sectionOptionParams,
  sectionSelection,
} from "./profile-sections.js";
import { PURPOSES, type Purpose, type PurposeName, purposeName, purposeWire } from "./purposes.js";
import { maxAgeOf, RecommendCache, recommendQuery } from "./recommend-get.js";
import { type RefundInput, refundAttrs } from "./refund.js";
import {
  RISK_FLAG_EVENTS,
  type RiskFlagAction,
  type RiskFlagInput,
  riskFlagAttrs,
} from "./risk-flag.js";
import { REGIONS, ROUTES } from "./routes.gen.js";
import {
  type SuggestionConvertedProps,
  type SuggestionEditedProps,
  type SuggestionFeedback,
  type SuggestionProps,
  type SuggestionRejectedProps,
  suggestionAttrs,
} from "./suggestions.js";
import { type TouchInput, touchAttrs } from "./touch.js";
import { pickTraceparent, validTraceparent } from "./trace.js";

/** POST /v1/subscriptions (IN-21). */
const SUBSCRIPTIONS_ROUTE = "/v1/subscriptions";

/** A person's age band (CS-62). Anything below `adult` makes them a minor. */
export type AgeBand = "under_13" | "13_15" | "16_17" | "adult" | "unknown";

/** A parent or guardian answering for a person below the age of consent (CS-62). */
export interface Guardian {
  /** Your reference for the guardian (an id, never an email address). */
  ref: string;
  /** How the guardian was verified, for example `email`, `card` or `id_check`. */
  method: string;
}

/** What set a preference write (PREF-5); `inferred` and `network` need a server credential. */
/** The answer to `consent.set` (CS-23). */
export interface ConsentSetResult {
  /** `applied` when the write was sent with `wait` and is in force (CS-15). */
  status: "accepted" | "applied";
  changeId: string;
  /** Where the answer holds (CS-13): the write's scope, else the org's default. */
  scope?: ConsentScope;
  /** Set with `wait`: true once the change is in force. */
  applied?: boolean;
  /** Set with `wait`: how long it took. */
  appliedInMs?: number;
  /** Set with `wait`: the state per purpose after the write (CS-16). */
  state?: ConsentPurposeStates;
  /** `pending` for a signed grant (the engine verifies it again), `no` for an unsigned write. */
  verified?: "pending" | "no";
  /** Set when signed: the receipt id the write was signed under. */
  receiptId?: string;
  /** What an unsigned write cannot do. */
  limits?: string[];
  /** True when this write set the person's opt-out of sale or sharing (CS-83). */
  saleShareOptOut?: boolean;
  /** True when this write cleared it. */
  saleShareOptIn?: boolean;
  /** The age band this write stored, and whether it makes the person a minor (CS-62). */
  ageBand?: AgeBand;
  minor?: boolean;
  /** The age of consent that applies where the person is. */
  ageOfConsent?: number;
  /** `parental` when this write was a guardian's answer. */
  receiptKind?: "self" | "parental";
  docs?: string;
}

/** The person's stored opt-out of sale or sharing (CS-83); `null` in a read when never set. */
export interface SaleShareOptOut {
  /** Set and not cleared by an opt-in. */
  active: boolean;
  /** What set it first: dsr, consent_api, cmp, gpc or preference_centre. */
  source: "dsr" | "consent_api" | "cmp" | "gpc" | "preference_centre";
  at: string;
  /** The consent change or rights request that set it. */
  ref: string | null;
  clearedAt: string | null;
  clearedRef: string | null;
}

export type {
  GroupListFilter,
  InterestOptions,
  LastEventsOptions,
  NextQuestion,
  NextQuestions,
  NextQuestionsOptions,
  ProfileCompleteness,
  ProfileFreshness,
  ProfileGroup,
  ProfileSection,
  ProfileTruncated,
  SectionOptions,
} from "./profile-sections.js";

/** What set a preference write (PREF-5); `inferred` and `network` need a server credential. */
export type PreferenceSource = {
  source?: "stated" | "inferred" | "network";
  /** 0..1; stated values are always 1. */
  confidence?: number;
  /** Who or what set the values (a person, a model id). */
  actor?: string;
  /**
   * The values' original time, for an import (PF-77): not in the future, not before 2000. A key
   * whose stored value is newer is left alone. The history shows the write as backdated.
   */
  setAt?: string | Date;
};

/** What a clear removes (PF-80): `stated` (default), `inferred`, `network`, `all` or a list. */
export type PreferenceClearSource =
  | "stated"
  | "inferred"
  | "network"
  | "all"
  | `${"stated" | "inferred" | "network"},${string}`;
/**
 * An entry of `not_interested` or `category` that looks like a node but is neither a network node
 * (dotted, GET /v1/network/taxonomy) nor `private/<kind>/<value>`. The write still succeeds: item
 * ids stay legal. `suggestion` is the dotted form when swapping `/` for `.` names a listed node.
 */
export type PreferenceWarning = {
  code: "unknown_interest_node";
  key: string;
  value: string;
  message?: string;
  suggestion?: string;
};

export type { BivrothaClient } from "./client.gen.js";
export type { RemoteConfig, SdkStatus } from "./config.js";
export {
  CONSENT_CHUNK,
  type ConsentBatchOptions,
  type ConsentBatchResult,
  type ConsentBatchRow,
  type ConsentBatchRowResult,
  type ConsentLookupResult,
  chunks as consentChunks,
} from "./consent-batch.js";
export { type ConsentSigner, consentReceiptMessage } from "./consent-sign.js";
export { type ConsentScope, type ConsentWait, ConsentWaitTimeoutError } from "./consent-wait.js";
export type { ReadMeta, ServerTiming } from "./deadline.js";
export { dedupeAttrs } from "./dedupe.js";
export { parseDelivery, type WebhookDelivery } from "./delivery.js";
export { ENV_NAMES, type EnvName, envDefault, envTest } from "./env.js";
export {
  type EnvelopeResult,
  MAX_ENVELOPE_BATCH,
  type SignedEnvelope,
  sendEnvelopes,
} from "./envelopes.js";
export { eventIdFrom } from "./event-id.js";
export {
  CONSENT_PROOF_FORMAT,
  type ConsentProof,
  type ConsentProofCheck,
  DELETION_RECORD_FORMAT,
  type DeletionEnvelope,
  type DeletionRecordCheck,
  DSR_EVIDENCE_FORMAT,
  type DsrEvidence,
  type DsrRecipient,
  type EvidenceCheck,
  type EvidenceJwks,
  SUBJECT_TIMELINE_FORMAT,
  type SubjectTimeline,
  type TimelineCheck,
  type TimelineEntry,
  verifyConsentProof,
  verifyDeletionRecord,
  verifyDsrEvidence,
  verifySubjectTimeline,
} from "./evidence.js";
export * from "./flags.js";
export { type Money, money, roundHalfEven, type Units, units } from "./money.js";
export { PROFILE_LIMIT_RULE, profileLimitsOf } from "./profile-limits.js";
export {
  REFUND_KINDS,
  type RefundInput,
  type RefundItem,
  type RefundKind,
  type RefundMoney,
  refundAttrs,
} from "./refund.js";
export {
  type DisputeInput,
  type DisputeKind,
  disputeClosedAttrs,
  disputeOpenedAttrs,
  RETURN_EVENTS,
  RETURN_REASONS,
  type ReturnedLine,
  type ReturnOutcome,
  type ReturnReason,
  type ReturnRequestedInput,
  type ReturnResolvedInput,
  returnRequestedAttrs,
  returnResolvedAttrs,
} from "./returns.js";
export {
  RISK_FLAG_EVENTS,
  type RiskFlagAction,
  type RiskFlagInput,
  riskFlagAttrs,
} from "./risk-flag.js";
export * from "./signal-keys.js";
export type {
  SuggestionConvertedProps,
  SuggestionEditedProps,
  SuggestionFeedback,
  SuggestionProps,
  SuggestionRejectedProps,
  SuggestionRejectReason,
} from "./suggestions.js";
export { TOUCH_ID_MAX, type TouchInput, touchAttrs } from "./touch.js";
export { duration, type Quantity, quantity } from "./values.js";

import type { SignalLevel } from "./signal-keys.js";

export {
  ambiguousPurpose,
  PURPOSES,
  type Purpose,
  type PurposeName,
  purposeName,
  purposeWire,
} from "./purposes.js";
export {
  type TraitSource,
  type TraitValue,
  type TraitValueOptions,
  traitValue,
} from "./trait.js";
export {
  type ConstructEventOptions,
  constructEvent,
  signWebhook,
  verifyWebhook,
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  type WebhookHeaders,
} from "./webhook.js";
export {
  SAMPLE_WEBHOOKS,
  WEBHOOK_SUCCESSORS,
  WEBHOOK_TYPES,
  type WebhookEvent,
  type WebhookEvents,
  type WebhookFamily,
  type WebhookType,
} from "./webhooks.gen.js";
export {
  AliasConflictError,
  type AliasConflictInfo,
  BivrothaError,
  CursorExpiredError,
  type FieldError,
  type Fix,
  InvalidCursorError,
  type NoticeInfo,
  PlanLimitReachedError,
  PlanUpgradeRequiredError,
  parseNotice,
  QuotaExceededError,
  type QuotaInfo,
  RateLimitError,
  type RateLimitInfo,
  type ResyncFrom,
  ServerOnlyError,
  WrongRegionError,
};

export const SDK_VERSION = "0.4.0";

/** What `recommend()` resolves: the answer, with the edge's own timing when it sent one. */
type Recommended = RecommendResponse & { serverTiming?: ServerTiming };

/** recommend()'s own timeout when neither the call nor the client sets one (RC-79). */
const RECOMMEND_TIMEOUT_MS = 1000;
/** `provenance.sdk` of every event this SDK builds. */
const SDK_NAME = "bivrotha-node";

export type Props = Record<string, unknown>;
/**
 * Event name to its properties. Declare it once through `Register` (generated from the tracking
 * plan by `bivrotha generate --live --format ts-augment`), pass it as `new Bivrotha<MyEvents>()`,
 * or write it.
 */
export type EventMap = Record<string, Props>;

/**
 * The one place an app declares its tracking plan and flags. Empty here; a generated file merges
 * into it (`bivrotha generate --live --format ts-augment --register=@bivrotha/node`,
 * `bivrotha generate flags --register=@bivrotha/node`), after which `track`, `flag` and `flagValue`
 * are typed with no type parameter.
 */
// biome-ignore lint/suspicious/noEmptyInterface: filled by declaration merging in the app
export interface Register {}
/** The event map of `Register`, or any name with any properties when the app declares none. */
export type RegisteredEvents = Register extends { events: infer E extends EventMap } ? E : EventMap;
/**
 * The traits of `Register` (the trait plan), or any properties when the app declares none. Names
 * starting with `$` (`$set`, `$inc` ...) are operators and are never checked.
 */
export type RegisteredTraits = Register extends { traits: infer T extends object }
  ? T & { [operator: `$${string}`]: unknown }
  : Props;
/** What a flag resolves to: its variant keys and the type of its value. */
export interface FlagShape {
  variant: string;
  value: unknown;
}
/** The flags of `Register`, or any key when the app declares none. */
export type RegisteredFlags = Register extends { flags: infer F } ? F : Record<string, FlagShape>;
/** A flag key: the keys of `Register["flags"]`, or any string. */
export type FlagKey = keyof RegisteredFlags & string;
/** Flag keys the app declared; `never` without `Register["flags"]`. */
export type DeclaredFlagKey = Register extends { flags: infer F } ? keyof F & string : never;
/** Any key while the app declares no flags; `never` once it does, so every key is checked. */
export type UndeclaredFlagKey = Register extends { flags: unknown } ? never : string;
type VariantOf<F> = F extends { variant: infer V extends string } ? V : string;
type ValueOf<F> = F extends { value: infer V } ? V : unknown;
/** The variant keys of flag `K`. */
export type FlagVariant<K extends FlagKey> = VariantOf<RegisteredFlags[K]>;
/** The value type of flag `K`. */
export type FlagValue<K extends FlagKey> = ValueOf<RegisteredFlags[K]>;

export type Region = keyof typeof REGIONS;
/** The edge host of each region (the generated table; kept under its earlier name). */
export const REGION_ENDPOINTS: Record<Region, string> = REGIONS;

export interface Identifier {
  /**
   * `push_token` (up to 4096 characters) marks the person reachable by push: it is kept as the
   * subject's contact flag and never links two people (a token moves between accounts on a shared
   * device).
   */
  kind:
    | "email"
    | "phone"
    | "device"
    | "network_id"
    | "push_token"
    | "postal_address"
    | "payment_instrument"
    | (string & {});
  value: string;
  /**
   * Email or phone only (server credentials): the old value this one replaces. It is removed from
   * the subject, with its hashed form, before `value` is linked. When the subject holds no such
   * value the event is still accepted and its receipt warns `replaces_not_found`.
   */
  replaces?: string;
}

/** One email or phone of a subject, masked: the raw value is never returned (GET /v1/profiles/{subject}/contacts). */
export interface ProfileContact {
  /** Opaque id for `contacts.remove`; not the value. */
  id: string;
  kind: "email" | "phone";
  /** For example `o***@example.com` or `+1***23`. */
  masked: string;
  addedAt: string;
  source: string;
  method: string;
  networkLinked: boolean;
}

/**
 * One of the other people or groups an event is about (MK-63), with the role they play in it. Give
 * the same fields as a subject: `accountId`, `anonymousId` (the property-scoped id), identifiers.
 * @since unreleased
 */
export interface EventParty {
  /** A lower-case letter followed by up to 31 lower-case letters, digits or `_`: `buyer`, `seller`, `recipient`. One party per role. */
  role: string;
  subject: Subject;
  /** The group this party stands for (store, team, account), 1 to 256 characters. */
  groupId?: string;
}

/** What became of one party of an event, in its receipt (MK-63). @since unreleased */
export interface PartyReceipt {
  role: string;
  /** `accepted`: profiled on its own consent. `anonymous`: counted, not profiled, left off the event; `reason` says why. */
  status: "accepted" | "anonymous";
  reason?: string;
  warnings?: ReceiptField[];
}

/** What became of one party of an event, in its fate (MK-63). @since unreleased */
export interface PartyFate {
  role: string;
  status: "anonymous" | "queued" | "stored" | "dropped" | "quarantined" | "failed";
  reason?: string;
}

export interface Subject {
  accountId?: string;
  anonymousId?: string;
  /**
   * A person known only by an id of another system, not a user of yours (a marketplace's buyer): the
   * profile is `ext:<namespace>:<id>` (`ext:<namespace>:<group>:<id>` with a scope), kept apart from every
   * person by that id alone. Alone in the subject (no `accountId` or `anonymousId`); a server credential
   * only. Metered as `external_profiles`, not billed, never shared or looked alike. `identifiers` link
   * it to another profile only when `verified: true`, and only inside its scope.
   */
  external?: ExternalSubject;
  /** The person's age band (CS-62), stored for them; a server credential only. Below `adult` makes them a minor. */
  ageBand?: AgeBand;
  /** Extra identifiers to link (raw values over TLS; the edge tokenises). */
  identifiers?: Identifier[];
}

/**
 * An external subject: `namespace` names the other system (lower-case, 1 to 64 characters of
 * `a-z 0-9 _ . -`), `id` is the person's id there (1 to 256 characters), `scope` is empty or
 * `group:<groupId>`: the same id in two groups is two profiles, and the group becomes the event's groupId.
 * @since unreleased
 */
export interface ExternalSubject {
  namespace: string;
  id: string;
  scope?: string;
}

/** Per-request context of the end user (NODE-6, EV-7). The IP is used for geo and bot scoring, then dropped. */
export interface Context {
  ip?: string;
  userAgent?: string;
  locale?: string;
  timezone?: string;
  /**
   * Where the end user is, for the region's consent default (CS-3): ISO 3166-1 alpha-2 country
   * ("US") and the ISO 3166-2 part after the dash ("QC"). Without them the edge uses `ip`, then
   * the forwarded client address, then the region the person was last seen in. Your server's own
   * address is never used.
   */
  country?: string;
  subdivision?: string;
  /** The end user's Global Privacy Control signal (Sec-GPC: 1). The edge stores it for the person (CS-4). */
  gpc?: boolean;
  page?: { url?: string; referrer?: string; path?: string; title?: string };
  /**
   * The typed context of a client the server speaks for (EV-21, EV-22), passed through as sent.
   * Without `surface` the edge marks a server-key event `server`; a backend that proxies a client
   * names the client's `surface` and `sessionId`, and the event then counts in that session.
   */
  surface?: Surface;
  sessionId?: string;
  app?: {
    name?: string;
    version?: string;
    build?: string;
    namespace?: string;
    installSource?: string;
  };
  os?: { name?: string; version?: string };
  device?: { model?: string; type?: DeviceType };
  screen?: { name?: string };
  campaign?: {
    source?: string;
    medium?: string;
    name?: string;
    term?: string;
    content?: string;
    community?: string;
  };
  network?: { type?: NetworkType };
  /** The capacity the person acted in (PF-18): seller, buyer, staff. A lower-case slug, at most 32 characters. */
  role?: string;
  /**
   * false: the event is about someone else (a gift, a child's shoes). It never writes the person's
   * own size or body values and counts at half weight for taste (PF-19).
   */
  forSelf?: boolean;
  /** Whom the event was for when not the person themselves (PF-19). */
  recipient?: Recipient;
  /** The id of one of the person's wearers (PF-20): the event builds that wearer's sizes. */
  wearer?: string;
}

/** Whom an event was for (`context.recipient`). */
export type Recipient =
  | "partner"
  | "children"
  | "parents"
  | "friends"
  | "colleagues"
  | "pets"
  | "clients";

/** How a wearer relates to the person; `self` is the person, every other value is someone else. */
export type WearerRelation = "self" | "child" | "partner" | "parent" | "friend" | "pet" | "other";

/** A named sub-profile of a person with its own sizes (PF-20). */
export interface Wearer {
  id: string;
  label: string;
  relation: WearerRelation;
  /** Aspect key -> sizes, e.g. `{ "footwear.size_kids": ["3Y"] }`. */
  sizes?: Record<string, string[]>;
  /** 7 to 730; default 120 for a child, 365 otherwise. */
  halfLifeDays?: number;
  /** Set by the server when the sizes last changed. */
  updatedAt?: string;
  /** 0.5^(age/halfLifeDays) since `updatedAt`. */
  confidence?: number;
  /** True when `confidence` is below 0.25. */
  stale?: boolean;
}

/** What `wearers.set` takes. */
export type WearerInput = Pick<Wearer, "label" | "relation" | "sizes" | "halfLifeDays">;

/**
 * One test profile (PF-123): the subject as a read names it, and its profile document (`preset` and sections).
 * @since unreleased
 */
export interface ProfileFixture {
  subject: string;
  profile: { preset?: "cold" | "buyer" | "seller" | "buyer_and_seller" | "heavy" } & Record<
    string,
    unknown
  >;
}
/**
 * One row of the list of test profiles, or with `subject` the stored document too.
 * @since unreleased
 */
export interface ProfileFixtureInfo {
  subject: string;
  updatedAt: string;
  bytes: number;
  profile?: Record<string, unknown>;
}
/** One page of test profiles. @since unreleased */
export interface ProfileFixturePage {
  fixtures: ProfileFixtureInfo[];
  nextCursor: string | null;
}

/**
 * Where an event came from (context.surface): 1 to 32 characters of a-z, 0-9, _ and -. Usual
 * values: web, app, ios, android, embed, extension, desktop, world, email, server, tv.
 */
export type Surface = string;
export type DeviceType = "mobile" | "tablet" | "desktop" | "tv" | "wearable" | "console" | "other";
export type NetworkType = "wifi" | "cellular" | "ethernet" | "offline" | "other";

export interface Contact {
  email?: string;
  phone?: string;
}

/**
 * What an event may trigger. `all` (default): everything. `profile_only`: profiles, traits, counters,
 * audiences, journey state and analytics update and nothing is sent (no journey step, webhook,
 * destination or audience notification). `none`: stored for analytics and revenue only.
 */
export type Effects = "all" | "profile_only" | "none";

/** How the event reached us (attributes.detection); the edge completes it for a late event. */
export interface Detection {
  /** Your name for the path the event took, a slug of at most 64 characters, e.g. "nightly_sync". */
  channel?: string;
  timing?: "realtime" | "catch_up" | "backfill" | "confirmation";
  /** Seconds between when it happened and when it reached us; the edge fills it when absent. */
  lagSeconds?: number;
}

/** Who caused an event. An event with no actor is by a person. */
export type ActorKind = "person" | "staff" | "system" | "automation" | "agent";
export interface Actor {
  kind: ActorKind;
  /** The actor's own id (a staff member, an agent, a rule); at most 128 bytes. */
  id?: string;
  /** The account or profile the actor acted for. */
  onBehalfOf?: string;
}

export interface SendOptions {
  /**
   * Who caused the event, in place of the client's `actor` option. Events by staff, system,
   * automation or agent actors do not count as the subject's own activity (last seen, sessions,
   * frequency, lifecycle).
   */
  actor?: Actor;
  /**
   * `false` says the event is not the customer acting (a billing sync, a scheduled job, a script's
   * import). With no actor it is stored with actor.kind automation: it counts as an event, a trait
   * and revenue, but not as the person being active. A server key only; true is the default.
   */
  interactive?: false;
  /**
   * The purpose the event is collected for; default analytics. "inherit" sends the event with no
   * purposes: the edge gives it the subject's stored consent purposes, else the region's default
   * purposes, else counts it in the anonymous lane. It passes this client's consent gate, because
   * the stored consent decides.
   */
  purpose?: Purpose | "inherit";
  context?: Context;
  /** Reference to the consent receipt in your consent tool (CON-5). */
  consentRef?: string;
  /** When it happened; default now. */
  occurredAt?: Date | string;
  /** Your own UUIDv7 event id, for dedupe across your retries. */
  eventId?: string;
  /**
   * "processed": send now (not queued) with `?wait=processed` and resolve when the engine has
   * processed the event, or after `timeoutMs`, with what became of it (a WaitedWrite). Server
   * credentials only. The event is queued either way: a wait that runs out is `reached: false`.
   */
  wait?: "processed";
  /** With wait: the longest the call waits, 100 to 10000 ms. Default 2000. */
  timeoutMs?: number;
  /**
   * Your sequence number for this event within one subject (EV-26): a non-negative whole number
   * that grows with each event you send for that subject. When two writes of one trait carry one,
   * the higher wins whatever their `occurredAt`; without one, the later `occurredAt` wins. Never
   * set by default. A decimal string is accepted for values beyond 2^53.
   */
  seq?: number | string;
  /**
   * Correct the stored event of `eventId` in place (EV-101; needs `eventId` and a key with the
   * `events:correct` scope, `full` covers it). Sent at once, not batched: the stored event is taken
   * away and this one stored under the same id. See `events.replace`.
   */
  replace?: boolean;
  /**
   * Your version number of this event (MK-67; server credentials only, a whole number from 1 to
   * 4294967295). Send the same `eventId` again with a higher revision to correct the stored event
   * (the receipt says `revised`); a revision at or below the stored one is dropped as
   * `stale_revision`. Needs a stable `eventId`.
   */
  revision?: number;
  /**
   * W3C trace context to attach to this event (`00-<trace id>-<parent id>-<flags>`). Default: the
   * incoming request's `traceparent` (the middleware reads it), else the active OpenTelemetry span.
   * An invalid value is not sent.
   */
  traceparent?: string;
  /** What the event may trigger; default all. Anything else needs a server credential. */
  effects?: Effects;
  /** How the event reached us, sent as attributes.detection. */
  detection?: Detection;
  /**
   * The group (store, team, account) the event is about, 1-256 characters: stored with the event,
   * a `group` dimension in analytics, and the group's network opt-out applies to it. It does not
   * add the person to the group; membership comes from group() and PUT /v1/groups.
   */
  groupId?: string;
  /**
   * Every group the event is about, one per kind: `{ store: "981", business: "12" }` (at most 8
   * kinds; a kind is a lower-case word, an id 1 to 256 characters). Analytics group by
   * `group:<kind>`, and group-unit computed traits fold the event once per group it names. Like
   * `groupId` it is a label and adds no membership.
   */
  groups?: Record<string, string>;
  /** Keep the event out of these aggregates (MK-104), for example a seller's view of their own item. */
  excludeFrom?: ExcludeFrom[];
  /**
   * The other people the event is about, each with a role (MK-63): an order's seller and buyer. At
   * most 4, one per role, server credentials only. The event stays one event (one id, one receipt,
   * one count); consent is checked per party and each party's profile, audiences and journeys see
   * it. Money (`revenue`) is the buyer's copy and `gmv` the seller's. With no `who` the first party
   * is the event's subject; with one, it must be one of the parties.
   * @since unreleased
   */
  parties?: EventParty[];
  /**
   * Major version of your registered schema for this event to validate against (EV-56). Omit or 0:
   * the latest active version. Overrides `ClientOptions.schemaVersions` for this call.
   */
  schemaVersion?: number;
  /**
   * A natural key for the fact this event reports (an order id): the first event of the property
   * and event name with this key is stored and later ones come back `duplicate` with reason
   * `dedupe_key`, whatever their eventId (EV-18). 1 to 256 characters.
   */
  dedupeKey?: string;
}

/**
 * The aggregates an event can be kept out of (MK-104). The event is still stored, counted in
 * revenue and kept in the person's own history.
 *   popularity          trending, popular, popular_in_segment, viewed_together
 *   co_purchase         bought_together
 *   reputation          computed traits and the counters audiences read
 *   lookalike_outcomes  the outcomes lookalike models learn from
 *   predictions         the features and labels prediction models train on
 */
export type ExcludeFrom =
  | "popularity"
  | "co_purchase"
  | "reputation"
  | "lookalike_outcomes"
  | "predictions";

/** What DELETE /v1/test-data answers (testData.clear): how many rows of the test lane went. */
export interface TestDataCleared {
  deleted: { profiles: number; events: number; memberships: number };
  requestId?: string;
}

/** What PATCH /v1/events/{id} answers (events.exclude). */
export interface EventExcluded {
  id: string;
  /** The list after the change. */
  excludeFrom: ExcludeFrom[];
  /** False when the event already had exactly this list. */
  changed: boolean;
  clientId?: string;
  requestId?: string;
}

/**
 * What events.delete and events.deleteMany answer (EV-103): what was deleted from the property.
 * An id the property does not have is `matched: 0, deleted: 0`, not an error.
 *
 * @since unreleased
 */
export interface EventsDeleted {
  dryRun: boolean;
  matched: number;
  deleted: number;
  subjects?: number;
  /** Absent on a dry run; the organisation reads what reached each destination under this id. */
  deletionId?: string;
  /** When the 7-day undo copy ends. */
  restorableUntil?: string | null;
  requestId?: string;
}

/**
 * What refunds.create takes (EV-103): name the purchase by `eventId` or by `orderId`.
 *
 * @since unreleased
 */
export interface RefundRequest {
  eventId?: string;
  orderId?: string;
  /** A decimal string such as "12.30"; omit to refund what is left. */
  amount?: string;
  /** ISO 4217, upper case; must match the purchase. */
  currency?: string;
  reason?: string;
  /** Once-only key: the same id again returns the stored refund and changes nothing. */
  refundId?: string;
  /** When the money went back (ISO). */
  occurredAt?: string;
  kind?: "refund" | "cancellation" | "return" | "chargeback";
  items?: { item_id: string; quantity?: number; amount?: string }[];
}

/**
 * One refund, as refunds.create, refunds.list and refunds.delete answer it.
 *
 * @since unreleased
 */
export interface Refund {
  id: string;
  eventId: string | null;
  orderId: string | null;
  refundId: string | null;
  /** `pending`: the purchase is not stored yet; it is applied when it arrives. */
  status: "applied" | "pending" | "rejected" | "expired";
  amount: string | null;
  currency: string | null;
  kind: "refund" | "cancellation" | "return" | "chargeback";
  reason: string;
  /** True when `refundId` was sent before: nothing changed. */
  replayed?: boolean;
  fullyRefunded?: boolean;
  requestId?: string;
}

/** SendOptions of a call that waits for processing. */
export type WaitOptions = SendOptions & { wait: "processed" };

/** A trait value an operator takes: a string up to 1024 characters, a number or a boolean. */
export type TraitScalar = string | number | boolean;

/**
 * Trait operators (EV-74) for `traits` and `identify`. Within one call they apply after the plain
 * values, in the order setOnce, inc, append, remove, unset; one key may be named by one operator.
 * Each is applied once per event id, so a retry never counts twice. Not for `track`.
 */
export interface TraitOps {
  /** Set a trait only when it has no value yet. */
  setOnce?: Record<string, TraitScalar | TraitScalar[]>;
  /** Add a number to a trait (a missing trait counts as 0). */
  inc?: Record<string, number>;
  /** Add values to a list trait, as a set (up to 100 values). */
  append?: Record<string, TraitScalar | TraitScalar[]>;
  /** Take values out of a list trait. */
  remove?: Record<string, TraitScalar | TraitScalar[]>;
  /** Remove traits (the same as sending null for each). */
  unset?: string[];
  /**
   * Who the write is for (EV-76). `"org"` (default): the value is the person's, read from any
   * property. `"property"`: it belongs to the property of this key; other properties and the
   * org-wide read never show it. A property keeps one value per trait key.
   * @since unreleased
   */
  scope?: TraitScope;
}

/**
 * Who a trait write is for; see {@link TraitOps.scope}.
 * @since unreleased
 */
export type TraitScope = "org" | "property";

/** SendOptions of `traits` and `identify`: the send options plus the trait operators. */
export type TraitOptions = SendOptions & TraitOps;

/** The operators of a call as the top-level body fields the edge reads. */
function traitOpFields(o: TraitOps): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (o.setOnce) out.$setOnce = o.setOnce;
  if (o.inc) out.$inc = o.inc;
  if (o.append) out.$append = o.append;
  if (o.remove) out.$remove = o.remove;
  if (o.unset) out.$unset = o.unset;
  if (o.scope !== undefined) {
    if (o.scope !== "org" && o.scope !== "property")
      throw new RangeError('traits: scope is "org" or "property"');
    if (o.scope === "property") out.scope = "property";
  }
  return out;
}

/** A rule set for runtime validation in development (NODE-7). */
export type TrackingPlan = Record<
  string,
  {
    required?: string[];
    properties?: Record<string, "string" | "number" | "boolean" | "object" | "array" | "any">;
    /** Allow properties not listed. Default true. */
    additional?: boolean;
  }
>;

export interface Logger {
  debug?(msg: string, meta?: unknown): void;
  /** Version guidance lines (`sdk_update_recommended`); console.info when absent. */
  info?(msg: string, meta?: unknown): void;
  warn?(msg: string, meta?: unknown): void;
  error?(msg: string, meta?: unknown): void;
}

/** A seq is a non-negative whole number (or its decimal string); anything else is refused before sending. */
function checkSeq(seq: number | string | undefined): void {
  if (seq === undefined) return;
  const ok =
    typeof seq === "number" ? Number.isSafeInteger(seq) && seq >= 0 : /^\d{1,19}$/.test(seq);
  if (!ok)
    throw new BivrothaError(0, "seq must be a non-negative whole number", "invalid_event", [
      { path: "seq", rule: "min" },
    ]);
}

/** MK-67: a revision is a whole number from 1 to 4294967295; anything else is refused before sending. */
function checkRevision(n: number): number {
  if (!Number.isInteger(n) || n < 1 || n > 4294967295)
    throw new BivrothaError(0, "revision is a whole number from 1 to 4294967295", "invalid_event", [
      { path: "revision", rule: "range" },
    ]);
  return n;
}

/** The proto-JSON `event.v1.Envelope` the edge accepts. */
/** A party as the edge reads it: the subject in the envelope's own fields. */
function partyWire(p: EventParty): NonNullable<Envelope["parties"]>[number] {
  if (!p || typeof p.role !== "string" || !/^[a-z][a-z0-9_]{0,31}$/.test(p.role))
    throw new TypeError(
      "party role is a lower-case letter followed by up to 31 lower-case letters, digits or _",
    );
  const s = p.subject ?? {};
  if (!s.anonymousId && !s.accountId && !s.identifiers?.length)
    throw new TypeError(`party "${p.role}" needs a subject: accountId, anonymousId or identifiers`);
  return {
    role: p.role,
    subject: {
      ...(s.anonymousId ? { propertyIdScoped: s.anonymousId } : {}),
      ...(s.accountId ? { accountId: s.accountId } : {}),
      ...(s.ageBand ? { ageBand: s.ageBand } : {}),
      ...(s.identifiers?.length ? { identifiers: s.identifiers } : {}),
    },
    ...(p.groupId ? { groupId: p.groupId } : {}),
  };
}

export interface Envelope {
  eventId: string;
  eventName: string;
  /** Left off unless pinned (`ClientOptions.schemaVersions` or `SendOptions.schemaVersion`). */
  schemaVersion?: number;
  occurredAt: string;
  /**
   * propertyIdScoped is the anonymous id; a server that only knows the account sends accountId
   * alone and the edge stores the event under it. Empty: the edge counts the event in the
   * anonymous lane (no_subject).
   */
  subject: {
    propertyIdScoped?: string;
    accountId?: string;
    ageBand?: AgeBand;
    identifiers?: Identifier[];
    /** An event about a group and no person (EV-92): server credentials only, and alone in the subject. */
    groupId?: string;
    /** A person known only by an id of another system (MK-65): server credentials only. */
    external?: ExternalSubject;
  };
  /** The send option dedupeKey (EV-18); the edge reads and removes it. */
  dedupeKey?: string;
  /** Absent with the send option purpose: "inherit". */
  purposes?: string[];
  consentRef?: string;
  /** The aggregates the event is kept out of (MK-104). */
  excludeFrom?: ExcludeFrom[];
  /** The other parties of the event, each with a role (MK-63). */
  parties?: { role: string; subject: Envelope["subject"]; groupId?: string }[];
  /** The sender's sequence number for this event within one subject (EV-26). */
  seq?: number | string;
  /** The sender's version of this event (MK-67); the highest revision of an id wins. */
  revision?: number;
  /** Trait operators of an identify or traits event (EV-74), as the edge reads them. */
  $setOnce?: Record<string, unknown>;
  $inc?: Record<string, number>;
  $append?: Record<string, unknown>;
  $remove?: Record<string, unknown>;
  $unset?: string[];
  context?: {
    pageUrl?: string;
    referrer?: string;
    userAgent?: string;
    locale?: string;
    timezone?: string;
    ip?: string;
    surface?: Surface;
    sessionId?: string;
    app?: Context["app"];
    os?: Context["os"];
    device?: Context["device"];
    screen?: Context["screen"];
    campaign?: Context["campaign"];
    network?: Context["network"];
    role?: string;
    forSelf?: boolean;
    recipient?: Recipient;
    wearer?: string;
  };
  /** Absent means all. */
  effects?: Effects;
  /** The group the event is about (SendOptions.groupId). */
  groupId?: string;
  /** The groups the event is about, by kind (SendOptions.groups). */
  groups?: Record<string, string>;
  attributes: Props;
  provenance: { sdk: string; sdkVersion: string };
  /** Who caused the event; absent means a person. */
  actor?: Actor;
  /** false: not the customer acting (SendOptions.interactive). Absent means interactive. */
  interactive?: false;
  /** W3C trace context of the request the event happened in; kept beside the receipt, not in the event. */
  traceparent?: string;
}

/** The typed context members (EV-21, EV-22) of a caller's context, left out when empty. */
function typedContext(c: Context): Partial<NonNullable<Envelope["context"]>> {
  const out: Partial<NonNullable<Envelope["context"]>> = {};
  if (c.surface) out.surface = c.surface;
  if (c.sessionId) out.sessionId = c.sessionId;
  if (c.role) out.role = c.role;
  if (c.forSelf !== undefined) out.forSelf = c.forSelf;
  if (c.recipient) out.recipient = c.recipient;
  if (c.wearer) out.wearer = c.wearer;
  for (const k of ["app", "os", "device", "screen", "campaign", "network"] as const) {
    const v = c[k];
    if (v && Object.keys(v).length) Object.assign(out, { [k]: v });
  }
  return out;
}

/**
 * Where a catalog item is in its life (RC-21). Anything but `active` makes the item unavailable and
 * keeps it out of every recommendation; a `sold` or `ended` item stays readable and usable as an
 * anchor until the catalog's `soldRetentionDays` pass.
 */
export type CatalogItemStatus = "active" | "reserved" | "sold" | "ended";

/** The condition of a catalog item (RC-17). */
export type CatalogItemCondition =
  | "new"
  | "new_with_tags"
  | "new_without_tags"
  | "like_new"
  | "very_good"
  | "good"
  | "fair"
  | "poor"
  | "for_parts"
  | "refurbished";

/** Who a catalog item is for (RC-17). */
export type CatalogItemGender = "women" | "men" | "unisex" | "girls" | "boys" | "kids" | "baby";

/** An owner (seller) record of a catalog: what `catalog.owners.put` takes (MK-106). */
export type CatalogOwnerStatus = "active" | "paused" | "suspended";
export interface CatalogOwnerInput {
  /** The owner id items carry in `owner`. */
  id: string;
  /** A new owner is `active`. A `paused` or `suspended` owner's items are left out of every recommend answer. */
  status?: CatalogOwnerStatus;
  /** 0 to 5; `null` clears it. */
  rating?: number | null;
  /** Merged by key (a key sent as `null` is removed); rules read them as `owner.<key>`. */
  attributes?: Record<string, string | number | boolean | string[] | null>;
}
/** One live listing of a catalog item on a channel (MK-72): its own link, price and availability. */
export interface CatalogOffer {
  /** A slug you choose (own-shop, a marketplace, a live stream); lower case, at most 64 characters. */
  channel: string;
  url?: string;
  price?: number;
  /** ISO 4217. */
  currency?: string;
  /** Default true; false when this listing is sold out or closed. The item stays available while any offer is. */
  available?: boolean;
  /** When the item was listed on this channel (ISO 8601). */
  listedAt?: string;
  /** The listing's own id on the channel. Not the item id: events carry the catalog id as `item_id`. */
  externalId?: string;
}
/** An item's offers with its availability, as `catalog.offers.get` and `put` return them. */
export interface CatalogItemOffers {
  catalog: string;
  id: string;
  /** True while any offer is available and the item is active. */
  available: boolean;
  status: CatalogItemStatus;
  offers: CatalogOffer[];
}
/** One availability change of `catalog.setAvailability` (MK-73). */
export interface CatalogAvailabilityInput {
  /** The catalog item id. */
  id: string;
  available: boolean;
  /** Units left; left out keeps the stored stock. An item at 0 is not recommended. */
  stock?: number;
  /** Change this channel's listing only; the item follows its offers. Left out, the item and all its offers change. */
  channel?: string;
  /** With `channel`: only the listing with this id on the channel. */
  externalId?: string;
}
/** What `catalog.setAvailability` answers. */
export interface CatalogAvailabilityResult {
  catalog: string;
  /** Items that matched. */
  updated: number;
  /** Ids no item (or no offer on the channel) matched; nothing was created. */
  unknown: string[];
  /** After this instant recommend answers leave a sold item out. */
  appliedAt: string | null;
}
/** What the numbers of a `catalog.putSignals` entry are (MK-76). */
export type CatalogSignalSemantics = "lifetime" | "rolling_7d" | "rolling_30d" | "daily";
/** Views and saves another system counted for one item (MK-76). */
export interface CatalogSignalInput {
  id: string;
  /** Where the counts were taken; leave out for the item as a whole. */
  channel?: string;
  views?: number;
  saves?: number;
  /** When the counts were taken (ISO 8601), within the last 35 days. */
  asOf: string;
  /** `lifetime`: a running total (the first report counts 0, the difference counts after it); `daily`; `rolling_7d` and `rolling_30d` are divided by 7 or 30. */
  semantics: CatalogSignalSemantics;
  /** The counts are click-throughs, weighted twice a view. */
  clicks?: boolean;
}
/** An owner record as `catalog.owners.list` returns it. */
export interface CatalogOwner {
  catalog: string;
  id: string;
  status: CatalogOwnerStatus;
  rating: number | null;
  attributes: Record<string, unknown>;
  updatedAt: string;
}

/** MK-20: the lift of an action on its goal (POST /v1/recommend, strategy `next_best`). */
export interface ExpectedLift {
  ratio: number;
  lo: number;
  hi: number;
  takers: number;
  goal: string;
}

/** MK-20: an item of a catalog of kind `actions`. */
export interface ActionItem extends CatalogItemInput {
  title: string;
}

/** MK-20: one action of `catalog.listActions`, with what the daily lift job measured (null until it ran). */
export interface ActionListed {
  id: string;
  title: string;
  goal: string | null;
  eligibleWhen: Record<string, unknown> | null;
  doneWhen: Record<string, unknown> | null;
  /** `ratio`, `lo`, `hi` and the counts are null below 50 people who took the action. */
  lift: {
    takers: number | null;
    takersConverted: number | null;
    ratio: number | null;
    lo: number | null;
    hi: number | null;
    computedAt: string | null;
  } | null;
}

/** A recommendation catalog item (same shape as PUT /api/v1/catalogs/items). */
export interface CatalogItemInput {
  id: string;
  /** MK-20, a catalog of kind `actions`: who the action is for, an audience-definition node. Written whole: leaving it out clears it. */
  eligibleWhen?: Record<string, unknown>;
  /** MK-20: when the action is done, so it is never returned again: `{ event, where? }`, `{ milestone }` or an audience-definition node. */
  doneWhen?: Record<string, unknown>;
  /** MK-20: the event the action should lead to; `next_best` ranks by how much more often the people who took it reached it. */
  goal?: string;
  /** RC-62: vectors in the catalog's declared client spaces, by space name (exactly the space's dimension), `null` removes one. `upsert` sends 200 items per request when any item carries them (a request body is capped at 8 MB). */
  vectors?: Record<string, number[] | null>;
  title?: string;
  url?: string;
  image?: string;
  price?: number;
  currency?: string;
  brand?: string;
  category?: string;
  attributes?: Record<string, unknown>;
  /** Free text, at most 5000 characters. */
  description?: string;
  condition?: CatalogItemCondition;
  /** Free text about the condition, at most 1000 characters. */
  conditionNote?: string;
  /** The size as the seller labels it, at most 64 characters. */
  size?: string;
  /** The system the size is in (US, EU, UK, INT, waist_inseam, ...), at most 32 characters; compared without case. */
  sizeSystem?: string;
  /** 1 to 32 values of at most 64 characters; one string is stored as a one-element list. */
  color?: string | string[];
  /** As `color`. */
  material?: string | string[];
  department?: string;
  gender?: CatalogItemGender;
  /** The variation group of the item (the sizes or colors of one product share it): a collapsing recommend answer holds one member per group, the one in the person's stated size. At most 256 characters. */
  groupId?: string;
  /** Every image in display order, at most 10 http(s) URLs; the first is the primary `image` (a different `image` is a 400). An item with only `image` has `[image]`. */
  images?: string[];
  /** Width of the primary image in pixels (1 to 20000). */
  imageWidth?: number;
  /** Height of the primary image in pixels (1 to 20000). */
  imageHeight?: number;
  /** The item is recommended from this instant on (ISO 8601); before it recommend skips it. `null` on a patch removes it. Must be before `availableUntil`. */
  availableFrom?: string | null;
  /** The item is recommended until this instant, exclusive (ISO 8601); after it recommend skips it and `ending_soon` ranks by it. `null` on a patch removes it. */
  availableUntil?: string | null;
  /** How the item is sold: fixed (default), auction, drop, group_buy or show. Filter with `filters.kinds`. */
  kind?: "fixed" | "auction" | "drop" | "group_buy" | "show";
  /** verified, unverified or flagged. A flagged item is never recommended unless the request sets `filters.includeFlagged`. `null` on a patch removes it. */
  authenticity?: "verified" | "unverified" | "flagged" | null;
  /** 0 (safe) to 1 (risky) from your own fraud check; filter with `filters.attributes.riskScore`. `null` on a patch removes it. */
  riskScore?: number | null;
  /** Audience ids (at most 20): only a person in one of them is recommended the item, and only with a `subject`. An unknown audience is 422 `unknown_audience`. */
  visibleTo?: string[] | null;
  /** Audience id (or `*` for everyone else) to the time the item becomes visible to it (ISO 8601): an early-access window. */
  visibleFrom?: Record<string, string> | null;
  /** Per BCP 47 tag (at most 50), the `title`, `url` and `image` to show in that locale; a recommend request with `locale` picks the exact tag, else the language. Sending it replaces the whole object. */
  translations?: Record<string, { title?: string; url?: string; image?: string }>;
  /** The item's live listings on its channels, at most 32 (MK-72): replaces the item's set when sent, left alone when not (`null` on a patch, or `[]`, removes them). While an item has offers its `available` is true when any offer is. Filter recommend with `filters.channels`. */
  offers?: CatalogOffer[] | null;
  available?: boolean;
  stock?: number;
  /** Default `active`: a PUT that leaves it out puts a sold item back on sale; `catalog.patch` is the safe way to change it. */
  status?: CatalogItemStatus;
  /** When the item sold; only with `status: "sold"`, defaults to the time it became sold. */
  soldAt?: string;
  owner?: string;
  locale?: string;
  /** When the item was first offered; newest and new_for_you rank on it. Defaults to first seen; an update that leaves it out never moves it. */
  listedAt?: string;
  /** Alias of `listedAt` on write (PUT only). On read, `createdAt` is when the server first saw the item. */
  createdAt?: string;
  updatedAt?: string;
  /** Your own change counter: a write with a lower version than the stored one is skipped. */
  version?: number;
  /** Shared node ids, and your own `private/<key>/<value>` nodes. Without a shared node the item is mapped from its category, title and brand (RC-41). */
  taxonomy?: Record<string, number>;
  /** Items that share it are the same product (a GTIN, an MPN or a style code, 1 to 256 characters); co-signals survive a sale (RC-60). */
  productKey?: string;
}

/** One row of the demand report (RC-112): consented interest in a value against the items for sale. */
export interface CatalogDemandRow {
  dimension: "taxonomy" | "brand" | "size";
  /** A taxonomy node id, or a brand or a size as the catalog's items spell it (lower case). */
  value: string;
  /** Consented subjects interested in the value; never under 50. */
  interested: number;
  /** Views in the last 30 days of items carrying the value. */
  views30d: number;
  /** Items of the catalog carrying the value that are available and in stock. */
  liveItems: number;
  /** interested / max(liveItems, 1): the order of the report, highest first. */
  interestedPerItem: number;
  /** unmet: no live item. scarce: above the 90th percentile of the catalog's rows of this dimension. served: the rest. */
  level: "unmet" | "scarce" | "served";
}

/** The demand report of one catalog (RC-112). `computedAt` is null before the daily job first ran. */
export interface CatalogDemand {
  catalog: string;
  computedAt: string | null;
  /** The floor: no row has fewer interested subjects. */
  kMin: number;
  rows: CatalogDemandRow[];
  nextCursor: string | null;
}

/** The five events the platform sends when a catalog item changes (RC-93). */
export type CatalogTriggerName =
  | "item_price_dropped"
  | "item_back_in_stock"
  | "item_sold"
  | "new_item_from_followed_owner"
  | "item_matched";

/** A cap: at most `max` events in `perSecs` seconds (60 or more). */
export interface CatalogTriggerCap {
  max: number;
  perSecs: number;
}

/** What `catalog.setTriggers` takes for one trigger; a setting left out is back at its default. */
export interface CatalogTriggerSettings {
  /** Switching on starts at the newest catalog change: nothing earlier is sent. */
  enabled: boolean;
  /** Catalogs whose changes count. Default: all. */
  catalogs?: string[];
  /** Interactions that make a person concerned. Default per trigger. */
  interactions?: Array<"item_saved" | "offer_made" | "item_added" | "item_viewed">;
  /** How far back an interaction counts, 1 to 365. Default 60. */
  windowDays?: number;
  /** item_price_dropped only: the smallest drop in percent. Default 5. */
  minDropPct?: number;
  /** The purpose the consent check uses. Default marketing. */
  purpose?: string;
  /** Most events of this trigger per person. Default 3 a day. */
  cap?: CatalogTriggerCap;
}

/** What one trigger counted: the changes read, the events sent and the people left out by reason. */
export interface CatalogTriggerCounters {
  changesRead: number;
  emitted: number;
  suppressed: { consent: number; trigger_cap: number; subject_cap: number; no_property: number };
}

/** The state of the org's catalog triggers (RC-93). */
export interface CatalogTriggers {
  orgId: string;
  triggers: Record<
    CatalogTriggerName,
    {
      enabled: boolean;
      settings: Required<Omit<CatalogTriggerSettings, "enabled" | "minDropPct">> & {
        minDropPct?: number;
      };
      /** The last catalog change this trigger has read. */
      cursorChangeId: number;
      /** Changes logged after the cursor that it has yet to read; 0 when off. */
      lag: number;
      updatedAt: string | null;
      last24h: CatalogTriggerCounters;
      last7d: CatalogTriggerCounters;
    }
  >;
  /** Most events of all triggers together per person. Default 5 a day. */
  subjectCap: CatalogTriggerCap;
  defaults: { cap: CatalogTriggerCap; subjectCap: CatalogTriggerCap };
}

/** What `catalog.preview` says of one item (RC-41). */
export interface CatalogMapPreview {
  id: string;
  taxonomy: Record<string, number>;
  taxonomySource: "manual" | "mapped" | "auto";
  /** No shared node was found. */
  unmapped: boolean;
  matches: {
    node: string;
    label: string;
    weight: number;
    via: "label" | "parent" | "category_map" | "synonym" | "value_map";
    words: { word: string; from: string; weight: number }[];
  }[];
}

/**
 * One change of `catalog.patch`: the id and any item field. A field you send is set, `null` clears
 * it (not `available`), a field you leave out is kept; `attributes` merge by key (a key with `null`
 * is removed); `taxonomy: null` returns the item to automatic mapping.
 */
export type CatalogPatchInput = { id: string } & {
  [K in Exclude<keyof CatalogItemInput, "id" | "createdAt">]?: K extends "available"
    ? CatalogItemInput[K]
    : CatalogItemInput[K] | null;
};

/** A write the server refused because the item holds a newer `updatedAt` or `version`. */
export interface CatalogSkipped {
  id: string;
  reason: "stale";
  storedUpdatedAt: string | null;
  storedVersion: number | null;
}

/** A catalog import from a file (`catalog.import`). */
export interface CatalogImport {
  id: string;
  catalog: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  url: string;
  format: string;
  mode: string;
  progress: {
    bytesRead: number;
    linesRead: number;
    upserted: number;
    skipped: number;
    rejected: number;
    deleted: number;
  };
  error: string | null;
  rejectsUrl: string | null;
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface CatalogImportOptions {
  /** https url of the file (NDJSON, a JSON array, CSV or product XML; gzip is detected). */
  url: string;
  catalog?: string;
  format?: "ndjson" | "json" | "csv" | "product_xml";
  compression?: "auto" | "gzip" | "none";
  mode?: "upsert" | "replace";
  /** A replace session of POST /catalogs/items/replace: the file only stages its ids there. */
  replaceId?: string;
  /** replace without replaceId: the most rejected lines that still allow the commit (default 0). */
  maxRejects?: number;
  /** What the load may cause (MK-44): `profile_only` or `none` for a history load, see CatalogEffects. */
  effects?: CatalogEffects;
}

/**
 * What a catalog write may cause besides storing the items (MK-44). `all` (default): a price drop,
 * a restock or a sale in it can start journeys with a catalog entry. `profile_only` and `none`:
 * the changes are logged with `quiet: true` and no journey enrols anyone for them.
 */
export type CatalogEffects = "all" | "profile_only" | "none";

/** One change the catalog log detected (GET /api/v1/catalogs/changes, MK-44). */
export interface CatalogChange {
  /** The cursor: pass the last one as `after`. */
  changeId: number;
  catalog: string;
  itemId: string;
  change:
    | "created"
    | "price_dropped"
    | "price_changed"
    | "back_in_stock"
    | "sold"
    | "ended"
    | "reserved"
    | "restored"
    | "removed";
  title: string | null;
  url: string | null;
  image: string | null;
  brand: string | null;
  category: string | null;
  groupId: string | null;
  /** The price after the change (before it, for `removed`). */
  price: number | null;
  previousPrice: number | null;
  currency: string | null;
  availableUntil: string | null;
  /** True when the write had effects other than `all`: no journey enrolled anyone for it. */
  quiet: boolean;
  at: string;
}

export type {
  Answer,
  CallInfo,
  InstrumentOptions,
  RequestInfo,
  ResponseInfo,
  Tracer,
  TracerSpan,
} from "./instrument.js";
export { opOf } from "./instrument.js";

/**
 * Besides the options below, a client takes the instrumentation hooks (`onRequest`, `onResponse`,
 * `onCall`, `requestId`, `tracer`, `traceparent`): see `InstrumentOptions` and "Instrumentation" in the README.
 */
export interface ClientOptions extends InstrumentOptions {
  /**
   * Schema major each event is validated against, e.g. `{ purchase: 2 }` (EV-56): pin an app
   * version to the schema it was built for. Events not listed, and 0, use the latest active
   * version; the field is then left off the event.
   */
  schemaVersions?: { readonly [event: string]: number };
  /** Edge base URL. Wins over `region`; default from `region`, else https://edge.bivrotha.com. */
  baseUrl?: string;
  /**
   * Regional edge host (`edge-<region>.bivrotha.com`). On the first send the client reads
   * GET /v1/status once; a region that is not listed live logs one warning and uses the default host.
   */
  region?: Region;
  /** Static server key. Mutually exclusive with clientId/clientSecret. */
  apiKey?: string;
  /** Set with apiKey to send it as a property secret (X-Bivrotha-* headers) instead of a bearer token. */
  propertyId?: string;
  clientId?: string;
  clientSecret?: string;
  /**
   * Token endpoint for clientId/clientSecret. Default https://app.bivrotha.com/api/oauth/token
   * (the management app issues edge JWTs; the edge itself has no token route).
   */
  tokenUrl?: string;
  /** Management API base for catalog writes. Default https://app.bivrotha.com. */
  managementUrl?: string;
  /** Granted purposes. Fail-closed: unset means nothing is sent. Per visitor, use withConsent. */
  consent?: readonly Purpose[];
  /**
   * Who causes the events of this client when it runs as staff, a system, a rule or an agent;
   * leave it unset for events by the people themselves. `SendOptions.actor` overrides it per call.
   */
  actor?: Actor;
  /** Per-attempt request timeout. Default 10s. */
  timeoutMs?: number;
  /**
   * The contract date (YYYY-MM-DD) this client was built against, sent as `API-Version` on every
   * edge and management call. It asserts a minimum and never selects behaviour: a date later than
   * the server's is refused (400 invalid_request, rule unknown_version), one older than the oldest
   * kept contract is too (version_retired). The server's answer names its own date in `API-Version`.
   */
  apiVersion?: string;
  /**
   * Events per batch; reaching it flushes at once. Default 20; 1 sends each event on its own; up to
   * 1000 (a server credential may send that many). Above 100 the client reads `limits()` once and
   * keeps to `serverBatch.maxEvents` of the edge it talks to (100 when the edge does not say).
   * A flush is also split so no request body passes `serverBatch.maxBodyBytes` (5 MiB).
   */
  flushAt?: number;
  /** Gzip a batch body over 1 KiB (`Content-Encoding: gzip`). Default true. */
  compress?: boolean;
  /** Flush the queue at least this often. Default 5s. */
  flushIntervalMs?: number;
  /** Queue cap; beyond it new events are dropped and reported to onError. Default 1000. */
  maxQueueSize?: number;
  /**
   * Where batches go when the edge cannot be reached (network error, 408, 429, 5xx after the
   * retries). They are replayed at construction and after each good flush; events keep their
   * `eventId`, so the edge de-duplicates a replay like a retry. Default: none (memory only).
   * `fileQueueStore` (`@bivrotha/node/queue-file`) and `redisQueueStore` (`@bivrotha/node/queue-redis`) are ready-made.
   * @since unreleased
   */
  queueStore?: QueueStore;
  /**
   * Called with the events the client gives up on: `queue_full` (past `maxQueueSize`),
   * `send_failed` (a 4xx the edge will never accept, or a transient failure with no `queueStore`
   * or one that refused the batch) and `shutdown` (still unsent at `shutdown()` with no store).
   * @since unreleased
   */
  onDrop?: (events: Envelope[], reason: DropReason, err?: unknown) => void;
  /** Retries for 408/429/5xx/network errors with full jitter, honouring Retry-After. */
  retry?: { maxRetries?: number; baseMs?: number; maxMs?: number };
  /** @deprecated BV-DEP-0006: use retry.maxRetries */
  maxRetries?: number;
  /**
   * An undici dispatcher passed to fetch: keep-alive (`new Agent({ keepAliveTimeout })`) or a proxy
   * (`new ProxyAgent(url)`). Ignored by runtimes whose fetch has no `dispatcher`.
   */
  dispatcher?: unknown;
  logger?: Logger;
  /** Background failures (queued sends, flag refresh). Default: logger.error, else console.error. */
  onError?: (err: unknown, info: { op: string; events?: number }) => void;
  /** Edit or drop (return null) each envelope before it is queued. */
  beforeSend?: (e: Envelope) => Envelope | null | undefined;
  /** Accept every call, send nothing (CI, local dev). Reads return empty results. */
  disabled?: boolean;
  /**
   * Test mode: every edge call carries `X-Bivrotha-Test: 1`. The edge validates and answers as
   * usual, keeps the events out of profiles, audiences, destinations, billing and the network, and
   * marks every response `Bivrotha-Test: 1`; reads return real data. Default from
   * BIVROTHA_TEST=1; an explicit value (including `false`) wins over the environment.
   */
  test?: boolean;
  /** Validate track() against this plan. */
  trackingPlan?: TrackingPlan;
  /** "throw" rejects bad events, "warn" logs them. Default "warn" outside NODE_ENV=production, else off. */
  validate?: "throw" | "warn" | false;
  /** Read the property's remote config (sampling, deny lists, kill switch). Default true. */
  remoteConfig?: boolean | { refreshMs?: number };
  /** Local flag evaluation: stream (SSE) updates, else poll every pollMs. */
  flags?: {
    stream?: boolean;
    pollMs?: number;
    bootstrap?: Flag[];
    /** Report how often each variant was served (default true): counts only, sent at most once a minute (AJ-75). */
    usage?: boolean;
  };
  /**
   * `recommend()` without a subject is sent as GET /v1/recommend (the answer is the same for
   * everyone) and the client keeps up to 100 answers for the `max-age` the edge sent, revalidating
   * with `If-None-Match`. `false` turns the cache off: every call asks the edge. Default true.
   */
  recommendCache?: boolean;
  /**
   * How long `recommend()` waits, in ms, unless the call sets `timeoutMs` (RC-79). Default 1000.
   * One attempt, never retried; the request carries `timeoutMs` 50 ms shorter so the edge answers
   * a slow engine with its non-personal list before this client gives up.
   */
  recommendTimeoutMs?: number;
  /**
   * `true` makes `recommend()` throw on a 429, a 5xx, a timeout and a network error. By default it
   * resolves `{ items: [], fallback: "unavailable", personalized: false, error }` and reports the
   * failure to `onError` (op `recommend`); a 400, 401, 403, 404, 413 or 421 always throws. A
   * call's own `throwOnError` wins.
   */
  throwOnError?: boolean;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** E.164-ish phone and lowercase/trim email. The edge tokenises; we never hash client-side. */
export function normalizeContact(c: Contact): Contact {
  const out: Contact = {};
  if (c.email) out.email = c.email.trim().toLowerCase();
  if (c.phone) {
    const digits = c.phone.replace(/[^\d+]/g, "");
    out.phone = digits.startsWith("+") ? `+${digits.slice(1).replace(/\+/g, "")}` : digits;
  }
  return out;
}

const uuid = () => crypto.randomUUID();
/** The edge requires UUIDv7 event ids. */
export function uuid7(now = Date.now()): string {
  const r = [...crypto.getRandomValues(new Uint8Array(10))].map((x) =>
    x.toString(16).padStart(2, "0"),
  );
  const ts = now.toString(16).padStart(12, "0");
  const variant = (Number.parseInt(r[2] ?? "0", 16) & 0x3f) | 0x80;
  const h = `${ts}7${r[0]?.slice(1)}${r[1]}${variant.toString(16)}${r.slice(3).join("")}`;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A JSON object from text; `{}` when the text is not one (a stream event with a damaged body). */
function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const unref = (t: unknown) => (t as { unref?: () => void } | undefined)?.unref?.();
const env = (k: string): string | undefined => {
  try {
    return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env?.[k];
  } catch {
    return undefined; // Deno without --allow-env throws on env reads
  }
};

/** Problems with props against the plan; empty when valid. */
export function checkEvent(plan: TrackingPlan, event: string, props: Props): string[] {
  const rule = plan[event];
  if (!rule) return [`unknown event "${event}"`];
  const out: string[] = [];
  for (const k of rule.required ?? []) if (props[k] === undefined) out.push(`${k}: required`);
  for (const [k, v] of Object.entries(props)) {
    const t = rule.properties?.[k];
    if (!t) {
      if (rule.additional === false) out.push(`${k}: not in the plan`);
      continue;
    }
    const actual = Array.isArray(v) ? "array" : v === null ? "null" : typeof v;
    if (t !== "any" && v !== undefined && actual !== t)
      out.push(`${k}: expected ${t}, got ${actual}`);
  }
  return out;
}

/** Longest the flush loop waits for an empty rate-limit bucket to refill. */
const MAX_RATE_PAUSE_MS = 5000;

/** Most events one flush may send (what a server credential may put in a batch). */
const MAX_FLUSH_AT = 1000;
/** Events per batch every key may send; the limit of a public key. */
const PUBLIC_BATCH = 100;
/** Body size a server batch may have on the wire (serverBatch.maxBodyBytes) until the edge says otherwise. */
const DEFAULT_BATCH_BYTES = 5 * 1024 * 1024;
/** Batch bodies over this size are gzipped. */
const GZIP_OVER_BYTES = 1024;

/** An import body over this size is gzipped (importEvents `gzip` overrides it). */
const IMPORT_GZIP_OVER_BYTES = 64 * 1024;
/** Marks a body for a gzip choice the caller made; JSON.stringify skips symbol keys, so it is never sent. */
const GZIP = Symbol("bivrotha.gzip");

/** The JSON text gzipped, or undefined when it is not over `over` bytes or this runtime cannot gzip. */
async function gzipOver(text: string, over: number): Promise<ArrayBuffer | undefined> {
  if (text.length <= over || typeof CompressionStream === "undefined") return undefined;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

/**
 * Splits items into parts whose JSON, as {"events":[...]}, stays within maxBytes (uncompressed, which
 * also bounds the wire size). An item over the limit on its own is sent alone; the edge refuses it.
 */
export function splitByBytes<T>(items: T[], maxBytes: number): T[][] {
  const parts: T[][] = [];
  let part: T[] = [];
  let size = 12; // {"events":[]}
  for (const it of items) {
    const n = new TextEncoder().encode(JSON.stringify(it)).length + 1;
    if (part.length && size + n > maxBytes) {
      parts.push(part);
      part = [];
      size = 12;
    }
    part.push(it);
    size += n;
  }
  if (part.length) parts.push(part);
  return parts;
}

/**
 * Durable home for batches the edge did not take. `take` removes what it returns.
 * @since unreleased
 */
export interface QueueStore {
  push(batch: Envelope[]): Promise<void>;
  take(max: number): Promise<Envelope[]>;
  size?(): Promise<number>;
}

/** @since unreleased */
export type DropReason = "queue_full" | "send_failed" | "shutdown";

/**
 * What `Bivrotha.forRequest` returns: the client bound to one request. `request.bivrotha` in Fastify.
 * @since unreleased
 */
export type RequestClient<E extends EventMap = RegisteredEvents> = ReturnType<
  Bivrotha<E>["forRequest"]
>;

/** Marks a flag read that must not count as an evaluation (`flagExposed` re-reads what was counted). */
const UNCOUNTED = Symbol("uncounted");

/** Shared by a client and every withConsent/forRequest child: one queue, one token, one cache. */
/** A request body that is text, not JSON (an import chunk): sent as is with its own content type. */
class RawBody {
  constructor(
    readonly text: string,
    readonly type: string,
  ) {}
}

class Core {
  #base: string;
  readonly retry: { maxRetries: number; baseMs: number; maxMs: number };
  readonly flushAt: number;
  readonly validate: "throw" | "warn" | false;
  readonly flags: FlagStore;
  /** Counts of served variants, reported to the edge; undefined when `flags.usage` is false. */
  readonly usage: FlagUsage | undefined;
  #queue: Envelope[] = [];
  #inflight = new Set<Promise<void>>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #jwt: { token: string; exp: number } | undefined;
  #config: RemoteConfig | undefined;
  #configAt = 0;
  #configLoading: Promise<void> | undefined;
  #closed = false;
  #draining: Promise<void> | undefined;
  #sentOk = false;
  /** Set by the first 421 wrong_region: the client has stopped and fails edge calls with it. */
  #halted: WrongRegionError | undefined;
  readonly #ins: Instrument;
  /** The RateLimit-* headers of the last edge answer that carried them. */
  lastRateLimit: RateLimitInfo | undefined;
  /** The Bivrotha-Quota-* headers of the last edge answer that carried them. */
  lastQuota: QuotaInfo | undefined;
  /** The Bivrotha-Notice of the last edge answer that carried one: a change announced for a later day (OP-91). */
  lastNotice: NoticeInfo[] | undefined;
  #pausedOn: RateLimitInfo | undefined;

  constructor(readonly o: ClientOptions) {
    if (o.maxRetries !== undefined)
      warnDeprecated("BV-DEP-0006", "maxRetries", "0.4.0", "0.6.0", "retry.maxRetries", o.logger);
    this.#base = (o.baseUrl ?? REGIONS[o.region ?? "us"] ?? REGIONS.us).replace(/\/+$/, "");
    this.#regionCheck = o.baseUrl === undefined && o.region !== undefined && o.region !== "us";
    this.retry = {
      maxRetries: o.retry?.maxRetries ?? o.maxRetries ?? 3,
      baseMs: o.retry?.baseMs ?? 100,
      maxMs: o.retry?.maxMs ?? 5000,
    };
    this.#ins = new Instrument(o, uuid7, "edge");
    this.flushAt = Math.min(Math.max(1, o.flushAt ?? 20), MAX_FLUSH_AT);
    this.validate =
      o.validate !== undefined ? o.validate : env("NODE_ENV") === "production" ? false : "warn";
    this.flags = new FlagStore({
      load: () => this.send("GET", ROUTES.flags),
      ...(o.flags?.stream
        ? {
            stream: (signal: AbortSignal) =>
              this.raw("GET", ROUTES.flagsStream, undefined, undefined, signal, true),
          }
        : {}),
      ...(o.flags?.pollMs !== undefined ? { pollMs: o.flags.pollMs } : {}),
      onError: (e) => this.report(e, { op: "flags" }),
    });
    this.usage =
      o.flags?.usage === false || o.disabled
        ? undefined
        : new FlagUsage(
            (counts) => this.send("POST", ROUTES.flagsUsage, { counts }),
            (e) => this.report(e, { op: "flags_usage" }),
          );
    if (o.flags?.bootstrap) this.flags.set(o.flags.bootstrap);
    if (o.queueStore) void this.#drain();
  }

  #drop(events: Envelope[], reason: DropReason, err?: unknown): void {
    if (!events.length || !this.o.onDrop) return;
    try {
      this.o.onDrop(events, reason, err);
    } catch (e) {
      this.report(e, { op: "onDrop", events: events.length });
    }
  }

  /** Replays the store, one drain at a time; stops at the first batch the edge still refuses. */
  #drain(): Promise<void> {
    const store = this.o.queueStore;
    if (!store || this.#halted) return Promise.resolve();
    this.#draining ??= (async () => {
      try {
        for (;;) {
          const chunk = await store.take(this.flushAt);
          if (!chunk.length || !(await this.#sendChunk(chunk))) break;
        }
      } catch (e) {
        this.report(e, { op: "queue" });
      } finally {
        this.#draining = undefined;
      }
    })();
    return this.#draining;
  }

  #exposed = new Set<string>();
  /**
   * True the first time this bucket id sees this variant of this flag (AJ-71). Bounded like
   * LocalFlags: at most 50 000 keys, the oldest forgotten first (at worst one duplicate exposure,
   * which readouts dedupe), never cleared wholesale.
   */
  firstExposure(key: string, bucketId: string, variant: string): boolean {
    const k = `${key}\u0000${variant}\u0000${bucketId}`;
    if (this.#exposed.has(k)) return false;
    this.#exposed.add(k);
    if (this.#exposed.size > 50_000) {
      const oldest = this.#exposed.values().next().value;
      if (oldest !== undefined) this.#exposed.delete(oldest);
    }
    return true;
  }

  /** The edge base URL in use (the default host when the configured region is not live). */
  get baseUrl(): string {
    return this.#base;
  }

  #regionCheck: boolean;
  #regionChecked: Promise<void> | undefined;

  /** First send with a `region`: one GET /v1/status; not listed live (or unreadable) falls back to the default host. */
  #checkRegion(): Promise<void> | undefined {
    if (!this.#regionCheck) return undefined;
    this.#regionChecked ??= (async () => {
      const region = this.o.region as Region;
      let live = false;
      try {
        const res = await (this.o.fetch ?? fetch)(`${REGIONS.us}${ROUTES.status}`, {
          headers: { "user-agent": `bivrotha-node/${SDK_VERSION}` },
          signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000),
        });
        if (res.ok) {
          const j = (await res.json()) as { endpoints?: Record<string, string> };
          live = typeof j.endpoints?.[region] === "string";
        }
      } catch {
        // unreadable status: treated as not live, below
      }
      if (live) return;
      this.#base = REGIONS.us;
      const msg =
        `region "${region}" is not live yet: using ${REGIONS.us}, where its data is served by the ` +
        "shared cell. Leave `region` unset until a region is announced as live.";
      if (this.o.logger?.warn) this.o.logger.warn(msg);
      else console.warn(msg);
    })();
    return this.#regionChecked;
  }

  #warnedNoSubject = false;

  /** Warns once per client: an event with neither id reaches no profile. */
  warnNoSubject(event: string): void {
    if (this.#warnedNoSubject) return;
    this.#warnedNoSubject = true;
    const msg =
      `event "${event}" has no anonymousId and no accountId: the edge counts it in the anonymous ` +
      "lane (no_subject) and it reaches no profile. Pass { accountId } or { anonymousId }.";
    if (this.o.logger?.warn) this.o.logger.warn(msg);
    else console.warn(msg);
  }

  report(err: unknown, info: { op: string; events?: number }): void {
    if (this.o.onError) this.o.onError(err, info);
    else if (this.o.logger?.error)
      this.o.logger.error(`bivrotha: ${info.op} failed`, { err, ...info });
    else console.error(`bivrotha: ${info.op} failed`, err);
  }

  async token(): Promise<string> {
    const o = this.o;
    if (o.apiKey) return o.apiKey;
    const now = Date.now();
    if (this.#jwt && this.#jwt.exp - 30_000 > now) return this.#jwt.token;
    const url = o.tokenUrl ?? "https://app.bivrotha.com/api/oauth/token";
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
    };
    const form = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: o.clientId ?? "",
      client_secret: o.clientSecret ?? "",
    });
    let urlPath = url;
    try {
      urlPath = new URL(url).pathname;
    } catch {
      // not an absolute URL: fetch will refuse it below
    }
    const call = this.#ins.call("oauth.token", "POST", urlPath);
    const attempt = call.begin(0, url, headers, form.toString());
    let res: Response;
    try {
      res = await (o.fetch ?? fetch)(url, { method: "POST", headers, body: form });
    } catch (e) {
      const err = new BivrothaError(
        0,
        e instanceof Error ? e.message : String(e),
        "network_error",
        [],
        attempt.id,
      );
      attempt.done({ status: 0, error: err, willRetry: false });
      call.end(0, err);
      throw e;
    }
    if (!res.ok) {
      const err = await BivrothaError.from(res);
      attempt.done({ status: res.status, requestId: err.requestId, error: err, willRetry: false });
      call.end(res.status, err);
      throw err;
    }
    attempt.done({
      status: res.status,
      requestId: res.headers.get("x-request-id") ?? undefined,
      willRetry: false,
    });
    call.end(res.status);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.#jwt = { token: j.access_token, exp: now + j.expires_in * 1000 };
    return j.access_token;
  }

  /**
   * One request with retries; resolves an ok Response or throws BivrothaError. Every attempt
   * carries a request id (`X-Request-Id`) and reports to the instrumentation hooks; the whole call
   * reports once to `onCall`.
   */
  async raw(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string,
    signal?: AbortSignal,
    stream = false,
    extraMs = 0,
    conditional?: { ifNoneMatch?: string | undefined },
    once = false,
  ): Promise<Response> {
    // an absolute URL is a management API call: its path is the operation
    let urlPath = path.split("?")[0] ?? path;
    if (/^https?:\/\//.test(path)) {
      try {
        urlPath = new URL(path).pathname;
      } catch {
        // keep the text
      }
    }
    const call = this.#ins.call(opOf(method, urlPath) ?? urlPath, method, urlPath, idempotencyKey);
    try {
      const res = await this.#attempts(
        call,
        method,
        path,
        body,
        idempotencyKey,
        signal,
        stream,
        extraMs,
        conditional,
        once,
      );
      call.end(res.status);
      return res;
    } catch (e) {
      if (e instanceof BivrothaError) call.end(e.status, e);
      else call.end(0);
      throw e;
    }
  }

  async #attempts(
    call: Call,
    method: string,
    path: string,
    body: unknown,
    idempotencyKey: string | undefined,
    signal: AbortSignal | undefined,
    stream: boolean,
    extraMs: number,
    conditional?: { ifNoneMatch?: string | undefined },
    once = false,
  ): Promise<Response> {
    const o = this.o;
    const f = o.fetch ?? fetch;
    const sleep = o.sleep ?? defaultSleep;
    if (this.#halted && !/^https?:\/\//.test(path)) throw this.#halted;
    await this.#checkRegion();
    for (let attempt = 0; ; attempt++) {
      let err: BivrothaError;
      let sent: ReturnType<Call["begin"]> | undefined;
      try {
        // Absolute URLs are management API calls: those take the key as a bearer token, never the property headers.
        const headers: Record<string, string> =
          o.propertyId && !/^https?:\/\//.test(path)
            ? { "x-bivrotha-property": o.propertyId, "x-bivrotha-secret": o.apiKey as string }
            : { authorization: `Bearer ${await this.token()}` };
        headers["user-agent"] = `bivrotha-node/${SDK_VERSION}`;
        if (o.apiVersion) headers["api-version"] = o.apiVersion;
        const text =
          body instanceof RawBody
            ? body.text
            : body !== undefined
              ? JSON.stringify(body)
              : undefined;
        let payload: string | ArrayBuffer | undefined = text;
        if (body !== undefined)
          headers["content-type"] = body instanceof RawBody ? body.type : "application/json";
        // an import is gzipped over 64 KiB; the caller's `gzip` (importEvents) decides either way
        const gzipPref =
          typeof body === "object" && body !== null
            ? (body as { [GZIP]?: boolean })[GZIP]
            : undefined;
        let over: number | undefined;
        if (path === ROUTES.batch) over = GZIP_OVER_BYTES;
        else if (path.split("?")[0] === ROUTES.bulkImport)
          over = gzipPref === true ? 0 : IMPORT_GZIP_OVER_BYTES;
        if (
          text !== undefined &&
          over !== undefined &&
          o.compress !== false &&
          gzipPref !== false
        ) {
          const gz = await gzipOver(text, over);
          if (gz) {
            payload = gz;
            headers["content-encoding"] = "gzip";
          }
        }
        if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
        // edge calls only: an absolute URL is the management API
        if (o.test && !/^https?:\/\//.test(path)) headers["x-bivrotha-test"] = "1";
        if (stream) headers.accept = "text/event-stream";
        if (conditional?.ifNoneMatch) headers["if-none-match"] = conditional.ifNoneMatch;
        const url = /^https?:\/\//.test(path) ? path : `${this.baseUrl}${path}`;
        sent = call.begin(attempt, url, headers, text);
        const timeout = stream ? undefined : AbortSignal.timeout((o.timeoutMs ?? 10_000) + extraMs);
        const sig = signal && timeout ? AbortSignal.any([signal, timeout]) : (signal ?? timeout);
        const init: RequestInit & { dispatcher?: unknown } = {
          method,
          headers,
          ...(payload !== undefined ? { body: payload } : {}),
          ...(sig ? { signal: sig } : {}),
          ...(o.dispatcher ? { dispatcher: o.dispatcher } : {}),
        };
        const res = await f(url, init);
        this.lastRateLimit = parseRateLimit(res.headers) ?? this.lastRateLimit;
        this.lastQuota = parseQuota(res.headers) ?? this.lastQuota;
        this.lastNotice = parseNotice(res.headers) ?? this.lastNotice;
        if (res.ok || (conditional && res.status === 304)) {
          sent.done({
            status: res.status,
            requestId: res.headers.get("x-request-id") ?? undefined,
            willRetry: false,
          });
          return res;
        }
        err = await BivrothaError.from(res);
      } catch (e) {
        if (e instanceof BivrothaError) err = e;
        else if (signal?.aborted) {
          sent?.done({ status: 0, willRetry: false });
          throw e;
        } else
          err = new BivrothaError(0, e instanceof Error ? e.message : String(e), "network_error");
      }
      // a network error has no answer to carry the id: the error names the one that was sent
      if (!err.requestId && sent) Object.assign(err, { requestId: sent.id });
      if (err instanceof WrongRegionError && !/^https?:\/\//.test(path)) this.#halt(err);
      const willRetry = !once && err.retryable && attempt < this.retry.maxRetries;
      sent?.done({ status: err.status, requestId: err.requestId, error: err, willRetry });
      if (!willRetry) throw err;
      const backoff = Math.random() * Math.min(this.retry.maxMs, this.retry.baseMs * 2 ** attempt);
      // the edge names how long until one request passes: wait that, not a shorter guess
      const waitMs = Math.max(
        err instanceof RateLimitError ? (err.retryAfterMs ?? 0) : 0,
        (err.retryAfter ?? 0) * 1000,
      );
      await sleep(Math.max(backoff, waitMs));
    }
  }

  /** The first 421 wrong_region stops this client: no flusher, no queue, no flag polling. */
  #halt(err: WrongRegionError): void {
    if (this.#halted) return;
    this.#halted = err;
    const dropped = this.#queue.length;
    this.#queue = [];
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.flags.close();
    this.usage?.close();
    this.report(err, { op: "wrong_region", events: dropped });
  }

  /** The 421 wrong_region that stopped this client, or undefined. */
  get halted(): WrongRegionError | undefined {
    return this.#halted;
  }

  /**
   * Between the requests of one run (import chunks, alias batches): when the last answer left no
   * request in its bucket, wait until the bucket is full again (RateLimit-Reset, at most a minute), so
   * the run paces itself instead of being refused and retried.
   */
  async pause(): Promise<void> {
    const rl = this.lastRateLimit;
    if (!rl || rl.remaining > 0 || rl.resetSeconds <= 0) return;
    // after the wait the bucket is full: a header-less answer must not make the next run wait again
    this.lastRateLimit = { ...rl, remaining: rl.limit, resetSeconds: 0 };
    await (this.o.sleep ?? defaultSleep)(Math.min(rl.resetSeconds, 60) * 1000);
  }

  async send<T>(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string,
    extraMs = 0,
  ): Promise<T> {
    const res = await this.raw(method, path, body, idempotencyKey, undefined, false, extraMs);
    const text = res.status === 204 ? "" : await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  #limits: Promise<EdgeLimits> | undefined;
  /**
   * The edge's limits document (GET /v1/limits) with this client's own credential, read once per
   * client and kept. A failed read is not kept, so the next call tries again.
   */
  limits(): Promise<EdgeLimits> {
    this.#limits ??= this.send<EdgeLimits>("GET", ROUTES.limits).catch((e: unknown) => {
      this.#limits = undefined;
      throw e;
    });
    return this.#limits;
  }

  /** What one batch may hold: `flushAt` kept to the edge's serverBatch limits when it is above 100. */
  async #batchCaps(): Promise<{ events: number; bytes: number }> {
    let events = this.flushAt;
    let bytes = DEFAULT_BATCH_BYTES;
    if (events > PUBLIC_BATCH) {
      try {
        const sb = (await this.limits()).serverBatch;
        events = Math.min(events, sb?.maxEvents ?? PUBLIC_BATCH);
        bytes = sb?.maxBodyBytes ?? bytes;
      } catch {
        events = Math.min(events, PUBLIC_BATCH); // unknown: stay with what every key may send
      }
    }
    return { events, bytes };
  }

  #recs = new RecommendCache<RecommendResponse>();

  /**
   * GET /v1/recommend?<query> (RC-78). With the cache on, an answer is reused for the `max-age` the edge
   * sent and then revalidated with its ETag: a 304 keeps the stored answer. One attempt, ended by `signal`.
   */
  async recommendGet(query: string, signal?: AbortSignal): Promise<RecommendResponse> {
    const cache = this.o.recommendCache !== false;
    const key = query ? `${ROUTES.recommend}?${query}` : ROUTES.recommend;
    const have = cache ? this.#recs.get(key) : undefined;
    if (have && Date.now() < have.freshUntil) return have.body;
    const res = await this.raw(
      "GET",
      key,
      undefined,
      undefined,
      signal,
      false,
      0,
      { ifNoneMatch: have?.etag },
      true,
    );
    const maxAge = maxAgeOf(res.headers.get("cache-control"));
    if (res.status === 304 && have) {
      have.freshUntil = Date.now() + maxAge * 1000;
      return have.body;
    }
    const body = JSON.parse(await res.text()) as RecommendResponse;
    const etag = res.headers.get("etag") ?? undefined;
    if (cache && etag) this.#recs.set(key, { etag, freshUntil: Date.now() + maxAge * 1000, body });
    return body;
  }

  /**
   * A read that may carry `timeoutMs` (OP-63): sent as ?timeoutMs=, used as the client's own abort
   * at timeoutMs + 50 ms (no retry past it), and the answer gets `serverTiming` and, at the
   * deadline, `fallback: "deadline"`. `inBody` puts timeoutMs in the body instead (recommend).
   */
  async read<T>(
    method: string,
    path: string,
    body?: unknown,
    timeoutMs?: number,
    inBody = false,
  ): Promise<T & ReadMeta> {
    const res = await this.readResponse(method, path, body, timeoutMs, inBody);
    const text = res.status === 204 ? "" : await res.text();
    return withReadMeta((text ? JSON.parse(text) : undefined) as T, res.headers);
  }

  /** `read` without the parsing: the Response, with the same `timeoutMs` handling; `conditional` sends If-None-Match. */
  async readResponse(
    method: string,
    path: string,
    body?: unknown,
    timeoutMs?: number,
    inBody = false,
    conditional?: { ifNoneMatch?: string | undefined },
  ): Promise<Response> {
    checkTimeoutMs(timeoutMs);
    const signal =
      timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs + ABORT_MARGIN_MS);
    try {
      return await this.raw(
        method,
        inBody ? path : withTimeoutMs(path, timeoutMs),
        body,
        undefined,
        signal,
        false,
        0,
        conditional,
      );
    } catch (e) {
      if (signal?.aborted && !(e instanceof BivrothaError))
        throw new BivrothaError(
          0,
          `no answer within timeoutMs (${timeoutMs}) + ${ABORT_MARGIN_MS} ms`,
          "timeout",
        );
      throw e;
    }
  }

  /** Remote config, refreshed in the background; a missing document means no rules. */
  config(): RemoteConfig | undefined {
    const rc = this.o.remoteConfig ?? true;
    if (!rc || this.o.disabled) return undefined;
    const every = (typeof rc === "object" ? rc.refreshMs : undefined) ?? 60_000;
    if (!this.#configLoading && Date.now() - this.#configAt > every) {
      this.#configAt = Date.now();
      this.#configLoading = this.raw("GET", ROUTES.sdkConfig)
        .then((r) => r.json() as Promise<RemoteConfig>)
        .then((c) => {
          this.#config = c;
          this.#noteVersion(c);
        })
        .catch((e: unknown) => {
          // 404: the property has no remote config; anything else is worth knowing.
          if (!(e instanceof BivrothaError && e.status === 404)) this.report(e, { op: "config" });
        })
        .finally(() => {
          this.#configLoading = undefined;
        });
    }
    return this.#config;
  }

  /** One warning or info line per process when this SDK is behind the guidance (DX-56). */
  #noteVersion(c: RemoteConfig): void {
    const n = sdkVersionNotice(c, sdkStatusOf(c, SDK_NAME, SDK_VERSION));
    if (!n) return;
    const l = this.o.logger;
    const sink = n.level === "warn" ? (l?.warn ?? console.warn) : (l?.info ?? console.info);
    sink.call(l, n.line);
  }

  /** This SDK against the remote config's `sdkVersions` guidance; `ok` before the config loaded. */
  sdkStatus(): SdkStatus {
    return sdkStatusOf(this.#config, SDK_NAME, SDK_VERSION);
  }

  /** Wait for the first config load (used by flush so a kill switch applies to queued events). */
  async configReady(): Promise<void> {
    this.config();
    await this.#configLoading;
  }

  enqueue(e: Envelope): void {
    if (this.#halted) return; // wrong_region: stopped, nothing is held
    const max = this.o.maxQueueSize ?? 1000;
    if (this.#queue.length >= max) {
      this.#drop([e], "queue_full");
      this.report(new BivrothaError(0, `queue full (${max}); event dropped`, "queue_full"), {
        op: "track",
        events: 1,
      });
      return;
    }
    this.#queue.push(e);
    if (this.#queue.length >= this.flushAt || this.#closed) void this.flush();
    else if (!this.#timer) {
      this.#timer = setInterval(() => void this.flush(), this.o.flushIntervalMs ?? 5000);
      unref(this.#timer);
    }
  }

  get pending(): number {
    return this.#queue.length;
  }

  /** Sends everything queued; resolves when every in-flight batch settled. Never rejects. */
  async flush(): Promise<void> {
    const caps = this.#queue.length ? await this.#batchCaps() : undefined;
    while (caps && this.#queue.length) {
      await this.#pauseIfDrained();
      const chunk = this.#queue.splice(0, caps.events);
      const p = this.#sendChunk(chunk, caps.bytes)
        .then((ok) => {
          if (ok) this.#sentOk = true;
        })
        .finally(() => this.#inflight.delete(p));
      this.#inflight.add(p);
    }
    if (this.#timer && !this.#queue.length) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    await Promise.all([...this.#inflight]);
    // the edge answered: replay what an earlier outage left in the store
    if (this.o.queueStore && this.#sentOk) {
      this.#sentOk = false;
      await this.#drain();
    }
  }

  /**
   * When the last answer said the bucket is empty (RateLimit-Remaining 0), waits for it to refill
   * before the next batch, at most MAX_RATE_PAUSE_MS, instead of sending into a 429. Each answer is
   * waited on once.
   */
  async #pauseIfDrained(): Promise<void> {
    const rl = this.lastRateLimit;
    if (!rl || rl === this.#pausedOn || rl.remaining > 0 || rl.resetSeconds <= 0) return;
    this.#pausedOn = rl;
    await (this.o.sleep ?? defaultSleep)(Math.min(rl.resetSeconds * 1000, MAX_RATE_PAUSE_MS));
  }

  /** Sends one batch; false when it did not arrive (stored or dropped, never thrown). */
  async #sendChunk(chunk: Envelope[], maxBytes = DEFAULT_BATCH_BYTES): Promise<boolean> {
    try {
      await this.configReady();
      const cfg = this.#config;
      const items = chunk
        .filter((e) => admits(cfg, e.eventName))
        .map((e) => (cfg?.redact?.length ? { ...e, attributes: redact(cfg, e.attributes) } : e));
      if (!items.length) return true;
      if (items.length === 1 && this.flushAt === 1) {
        await this.send("POST", ROUTES.events, items[0], items[0]?.eventId);
      } else {
        // one request per part: a batch never passes the edge's body limit
        for (const part of splitByBytes(items, maxBytes))
          await this.send("POST", ROUTES.batch, { events: part }, uuid());
      }
      return true;
    } catch (e) {
      if (e !== this.#halted) this.report(e, { op: "flush", events: chunk.length }); // halt() reported it
      // a 4xx would fail again on every replay: only an outage is worth keeping
      const transient = e instanceof BivrothaError && e.retryable && !this.#halted;
      const store = this.o.queueStore;
      if (transient && store) {
        try {
          await store.push(chunk);
          return false;
        } catch (pe) {
          this.report(pe, { op: "queue", events: chunk.length });
          this.#drop(chunk, "send_failed", pe);
          return false;
        }
      }
      this.#drop(chunk, "send_failed", e);
      return false;
    }
  }

  async shutdown(): Promise<void> {
    this.#closed = true;
    this.flags.close();
    await this.flush();
    await this.usage?.flush();
    await this.#draining;
    const rest = this.#queue.splice(0);
    const store = this.o.queueStore;
    if (!rest.length) return;
    if (!store) return this.#drop(rest, "shutdown");
    try {
      await store.push(rest);
    } catch (e) {
      this.report(e, { op: "queue", events: rest.length });
      this.#drop(rest, "shutdown", e);
    }
  }
}

// Hand-off from #child to the constructor, so children share one Core without a public constructor arg.
let nextChild: [Core, ChildState] | undefined;

type ChildState = {
  consent: readonly Purpose[] | undefined;
  subject: Subject;
  context: Context | undefined;
  traceparent?: string | undefined;
};

/** One page of GET /v1/groups. */
export interface GroupListResult {
  groups: {
    groupId: string;
    kind?: string | null;
    /** The group directly above this one (EV-93); null or absent when it has none. */
    parent?: string | null;
    members?: number;
    updatedAt?: string;
    role?: string;
    since?: string;
  }[];
  nextCursor?: string | null;
}

export type GroupProposalStatus = "proposed" | "accepted" | "dismissed";

/** One proposed group of GET /v1/groups/proposals (EV-90). */
export interface GroupProposal {
  id: string;
  kind: string;
  basis: "postal_address" | "payment_instrument";
  members: { subject: string }[];
  createdAt: string;
  status: GroupProposalStatus;
  groupId?: string | null;
  decidedAt?: string | null;
  decidedBy?: string | null;
}

/** One page of GET /v1/groups/proposals. */
export interface GroupProposalList {
  proposals: GroupProposal[];
  nextCursor: string | null;
}

/** A list was longer than its cap: `dropped` entries went (the oldest of a PATCH, the tail of a PUT). */
export type TruncatedWarning = { code: "truncated"; key: string; cap: number; dropped: number };
/**
 * One element of a list preference (PF-75): a plain value, or the value with its own strength
 * (`weight` 0..1, default 1), an `expiresAt` in the future, a `note` (200 characters) and the
 * `addedAt` it was added.
 */
export type PreferenceEntry =
  | string
  | {
      value: string;
      weight?: number;
      expiresAt?: string | Date;
      addedAt?: string | Date;
      note?: string;
    };
/** One page of a subject's hide list (`hidden_items`). */
export interface HiddenItemsPage {
  count: number;
  items: Array<{ itemId: string; addedAt: string; expiresAt: string | null }>;
  nextCursor: string | null;
}

/** The fields every document read carries, typed from the edge schema (PF-6, PF-7, PF-8, PF-11). */
type DocumentMeta = Pick<
  ProfileDocument,
  | "etag"
  | "consistent"
  | "consistency"
  | "scope"
  | "property"
  | "aspects"
  | "affinities"
  | "maturity"
>;

export interface Profile extends DocumentMeta {
  known?: boolean;
  /** True when the document was answered from a stored test profile (`fixtures.put`), not from events. */
  fixture?: boolean;
  /** The profile the subject resolves to. After a merge it is the kept profile's id. */
  profileId?: string | null;
  /**
   * Set when the subject was the id of a profile that was merged away: the profile it went into
   * (the same as `profileId`). The retired id keeps resolving to it; an unmerge gives it back its own profile.
   */
  mergedInto?: string;
  /** Set with `mergedInto`: the retired profile id the subject named. */
  requestedProfileId?: string;
  /** The retired profile ids that resolve to this profile (those your organization held an id on). Absent when none. */
  mergedFrom?: string[];
  asOf?: string;
  /** An aspect value also has `confidence` (after decay) and `method`; see the traits guide. */
  traits?: Props;
  preferences?: Record<
    string,
    {
      value: unknown;
      source?: string;
      confidence?: number;
      updatedAt?: string;
      /** PF-75: per-entry detail of a list (weight, expiry, note). */
      entries?: Array<{
        value: string;
        weight?: number;
        expiresAt?: string | null;
        addedAt?: string;
        note?: string;
      }>;
    }
  >;
  interests?: Record<
    string,
    | number
    | {
        score: number;
        source?: string;
        nodeKind?: "network" | "private";
        context?: "buy" | "sell" | "source";
        /** The newest signal of a first-party interest; null for a network interest (use `recency`). */
        lastSignalAt?: string | null;
        /** How long ago the newest signal was: `7d`, `30d`, `90d` or `older` (PF-36). */
        recency?: "7d" | "30d" | "90d" | "older" | null;
        /** The half-life the interest decays with, in days (PF-33). */
        halfLifeDays?: number;
        /** When decay alone takes it under the org's threshold; null when it already is (PF-35). */
        belowThresholdAt?: string | null;
      }
  >;
  /** Interests a purchase set aside (PF-34): the node and when it comes back. */
  suppressedInterests?: {
    node: string;
    until: string;
    reason: "purchase";
    eventId?: string | null;
  }[];
  segments?: { id: string; enteredAt?: string }[];
  predictions?: Record<string, number>;
  flags?: Record<string, string>;
  consent?: { purposes?: string[]; receipt?: string; jurisdiction?: string };
  /** The org's own intent and lifecycle (PF-3): `{intent: {value: "compare", code: 2, since}, ...}`. */
  state?: ProfileDocument["state"];
  /** Only when `include` names `freshness` (PF-8). */
  freshness?: ProfileFreshness;
  /** Only when `include` names `completeness` (PF-120): the share of each named set the person has answered. */
  completeness?: ProfileCompleteness;
  /** Echo of the `minConfidence` read option (PF-121). */
  minConfidence?: number;
  [k: string]: unknown;
}

/** Which case the ids of one person are in (EV-86). */
export type ConsentCase =
  | "none"
  | "anonymous_only"
  | "account_only"
  | "both_agree"
  | "both_disagree";

/** The receipt (or revocation) whose answer decides when a person's ids disagree: the newest. */
export interface GoverningReceipt {
  /** null for a denial that is not a revocation. */
  id: string | null;
  /** The id the receipt was recorded on. */
  subject: string;
  createdAt: string | null;
  revoked: boolean;
  changeId: string;
  source: string;
}

/** Consent across linked ids explained: one rule, per purpose the newest answer wins (EV-86, EV-Q10). */
export interface EffectiveConsent {
  case: ConsentCase;
  purposes: PurposeName[];
  denied: PurposeName[];
  governingReceipt: GoverningReceipt | null;
  governedBy: { receiptId: string | null; subject: string } | null;
  answers: {
    scope: string;
    value: "granted" | "denied";
    governedBy: { receiptId: string | null; subject: string; changeId: string };
  }[];
}

/** One purpose or scope of the consent state (CS-16). */
export interface ConsentPurposeState {
  /** `unset` is never asked; `default` is not asked but the person's region collects it by default. */
  value: "granted" | "denied" | "unset" | "default";
  at: string | null;
  receiptId: string | null;
  changeId: string | null;
  basis:
    | "consent"
    | "region_default"
    | "strictly_necessary"
    | "legitimate_interest"
    | "contract"
    | null;
  source: "api" | "webhook" | "preference_centre" | "import" | null;
  subjectRef: string | null;
  scope: ConsentScope | null;
  noticeVersion: string | null;
  /** True when the only answer is a grant older than the region's maxAgeDays; `value` is then `unset` (CS-19). */
  expired?: boolean;
  /** When the expired grant stopped counting. */
  expiredAt?: string;
  /** On a granted purpose under a region with maxAgeDays: when the answer stops counting. */
  expiresAt?: string;
  /** Whole days until expiresAt. */
  expiresInDays?: number;
  /** The purpose's answer was given under a notice a material one replaced: it no longer counts (CS-18). */
  reconsent?: { reason: "notice_version_changed"; version: string; since: string };
  /** The next material notice that will make the answer stale at invalidatesAt. */
  pendingNotice?: { version: string; invalidatesAt: string };
}

/** The state per purpose, as `consent.get` and a waited write return it. */
export type ConsentPurposeStates = Record<PurposeName, ConsentPurposeState>;

export interface ConsentState {
  subject: string;
  /** The person-level consent and the receipt each answer rests on (EV-86). */
  effective?: EffectiveConsent;
  /** The property the read was made as (CS-13); null when none. */
  propertyId?: string | null;
  /** The region the defaults were judged in. */
  region?: string;
  /** The region policy the `default` values came from. */
  policy?: { region: string; mode: "opt_in" | "opt_out" };
  /** Value per purpose: granted, denied, unset (never asked) or default (CS-16). */
  state?: ConsentPurposeStates;
  /** The same per consent scope (analytics, personalization_site, ...). */
  scopes?: Record<string, ConsentPurposeState>;
  /** Other properties of the org that hold answers of their own for the person. */
  otherProperties?: { propertyId: string; purposes: PurposeName[]; denied: PurposeName[] }[];
  /** The org's default scope for writes that name none. */
  defaultScope?: ConsentScope;
  ids: string[];
  /** The subject and every id linked to it: consent is read for the person. */
  found: boolean;
  purposes: PurposeName[];
  denied: PurposeName[];
  /** While `active`, advertising, research and clean_room use is refused whatever was granted. */
  saleShareOptOut: SaleShareOptOut | null;
  /** Whether the person must be asked again: a grant they hold was given under a notice a material one replaced (CS-18). */
  reconsent?: { required: boolean; byVersion?: string; since?: string };
  /** The next material notice that will make a held grant stale. */
  pendingNotice?: { version: string; invalidatesAt: string };
  /** The age band stated for the person, and what it switches off (CS-62). */
  ageBand: AgeBand | null;
  /** True when `ageBand` is below adult: advertising, research and clean_room are off. */
  minor: boolean;
  /** The age of consent that applies: the region row's own, else the built-in table (16 if unlisted). */
  ageOfConsent: number;
  /** True when every purpose that needs consent also needs a parental receipt. */
  needsParental: boolean;
  /** True when a live parental receipt exists. */
  parentalReceipt: boolean;
  receiptKind: "self" | "parental" | null;
  /** The answer in force per scope, with the id it was recorded on. */
  answers: {
    scope: string;
    purposes: PurposeName[];
    value: "granted" | "denied";
    at?: string;
    subjectRef: string;
    receiptId?: string;
    changeId: string;
    source: string;
    noticeVersion?: string;
    appliesTo: "org" | "property";
    propertyId?: string;
  }[];
  receipts: {
    id: string;
    subjectRef: string;
    scopes: string[];
    purposes: PurposeName[];
    verified: boolean;
    revokedAt?: string;
    createdAt: string;
  }[];
}

/** What a revoke did, as machine-readable effects (collection_stopped, audiences_exited, ...). */
export interface RevokeResult {
  status: "accepted" | "applied";
  /** Where the revoke held (CS-13). */
  scope?: ConsentScope;
  applied?: boolean;
  appliedInMs?: number;
  state?: ConsentPurposeStates;
  subject: string;
  revoked: string[];
  erase: boolean;
  effects: string[];
  changeId: string;
  /** `/v1/consent/changes/{changeId}`: what `consent.change` reads. */
  statusUrl?: string;
}

/** One effect of a consent change (GET /v1/consent/changes/{changeId}). */
export interface ConsentChangeEffect {
  effect: string;
  status: "pending" | "done" | "failed" | "not_applicable";
  completedAt: string | null;
  /** Set on `destination_removed`. */
  destinationId?: string;
  detail?: Record<string, unknown>;
}

/** Where a revoke, erase or consent write stands: its effects, each pending, done, failed or not applicable. */
export interface ConsentChange {
  changeId: string;
  kind: "revoke" | "set" | "webhook";
  source: string;
  /** The keyed hash of the subject, never the id. */
  subject: string;
  revoked: string[];
  erase: boolean;
  createdAt: string;
  status: "pending" | "completed" | "failed";
  completedAt: string | null;
  effects: ConsentChangeEffect[];
}

/** One id of a profile document's `identities` section. */
export interface ProfileIdentity {
  /** anonymous_id, account_id, person_id, external_id, device_id, contact_token, network_id or an org-declared kind. */
  kind: string;
  id: string;
  /** external_id only: the namespace the id lives in. */
  namespace?: string;
  firstSeen?: string | null;
  lastSeen?: string | null;
  /** anonymous_id and device_id only: accounts seen on it; above 1 the device is shared (PF-22). */
  sharedWith?: number;
}

/** Result of alias (POST /v1/alias). */
export interface AliasResult {
  profileId: string;
  merged: boolean;
  accountWasKnown: boolean;
  eventsMoved: number;
  /** consent_conflict: the two ids had answered differently; the newest answer decides per purpose. */
  warnings?: { code: string; governingReceipt?: GoverningReceipt | null }[];
  /** An earlier guest profile of this visitor expired: its history was not re-attached (PF-Q9). */
  previousGuestExpired?: boolean;
}

/** One pair of aliasBatch: the anonymous id and the account it belongs to. */
export interface AliasPair {
  anonymousId: string;
  accountId: string;
  /** When the link was seen (not in the future); default now. History is back-filled with it. */
  observedAt?: Date | string;
}

/** The outcome of one pair of aliasBatch. */
export interface AliasBatchRow {
  /** Position of the pair in the list you sent. */
  index: number;
  /**
   * merged (two profiles became one), linked, noop (already one profile), denied (no
   * personalization consent for either id), conflict, frozen or invalid.
   */
  status: "merged" | "linked" | "noop" | "denied" | "conflict" | "frozen" | "invalid";
  profileId?: string;
  merged?: boolean;
  accountWasKnown?: boolean;
  eventsMoved?: number;
  error?: { code: string; message: string; details?: AliasConflictInfo };
}

/** What aliasBatch returns: one row per pair, in order, and the count of each status. */
export interface AliasBatchResult {
  results: AliasBatchRow[];
  counts: Record<AliasBatchRow["status"], number>;
  /** true when the call was a dry run: nothing was changed. */
  dryRun: boolean;
}

/** One event's fate, as GET /v1/events/{id}, GET /v1/events and POST /v1/events/fates return it. */
export interface EventFate {
  id: string;
  status: string;
  /** Opens the event in the dashboard debugger (DX-95). */
  traceUrl?: string;
  /** bot:/policy:/schema: when quarantined; consent:<code> or tombstoned when dropped; duplicate or not_stored when processed; engine_failed when failed. */
  reason?: FateReason;
  detail?: string[];
  propertyId?: string;
  eventName?: string;
  /** Name of the source that sent the event (provenance.source): a named source, `default` or `property-key`. Absent only on events received before sources were stamped. */
  source?: string;
  subject?: { anonymousId?: string; accountId?: string };
  /** Only GET /v1/events/{id} resolves it. */
  profileId?: string;
  purposes?: { claimed?: string[]; kept?: string[]; dropped?: string[]; reason?: string };
  warnings?: ReceiptField[];
  /** The consent decision made for the event, as its receipt showed it (CS-7). */
  consent?: ReceiptConsent;
  lane?: "live" | "backfill" | "test";
  late?: boolean;
  /** How old the event was on arrival, in seconds (EV-25). */
  ageSeconds?: number;
  /** What the property's late-event rule kept the event out of (EV-25). */
  skipped?: ("journeys" | "destinations")[];
  /** The version of the property's event policy the edge judged the event by; absent for the default policy. */
  policyVersion?: number;
  /** What became of each party of an event that names several (MK-63); absent for one subject. */
  parties?: PartyFate[];
  receivedAt?: string;
  occurredAt?: string;
  processedAt?: string;
  storedAt?: string;
  duplicateOf?: string;
  /** The aggregates the event is kept out of (MK-104); absent when none. */
  excludeFrom?: ExcludeFrom[];
  [k: string]: unknown;
}

/** Filters and paging of GET /v1/events (events.list, events.iterate). */
export interface EventListOptions {
  status?:
    | "queued"
    | "processed"
    | "stored"
    | "quarantined"
    | "failed"
    | "test"
    | "anonymous"
    | "dropped";
  subject?: string;
  eventName?: string;
  /** Prefix of the fate's reason, for example `schema:` or `policy:unknown_event`. */
  reason?: string;
  /** A source name (`default`, `property-key` or a named source); `-` matches events from before sources were stamped. */
  source?: string;
  /** receivedAt range: from inclusive, to exclusive; a Date or an RFC 3339 string. */
  from?: Date | string;
  to?: Date | string;
  /** The `nextCursor` of the previous page. */
  cursor?: string;
  limit?: number;
}

/** One meter as the edge holds it: blocked means it answers 429 quota_exceeded. */
export interface WhoamiQuota {
  blocked: boolean;
  /** RFC 3339 time the block began; null when not blocked. */
  since: string | null;
}

/** What GET /v1/limits answers (the keys the SDK reads; the document has more, see GET /v1/limits). */
export interface EdgeLimits {
  maxBodyBytes: number;
  maxBatchEvents: number;
  maxStringChars: number;
  /** The buckets a request is taken from and who each applies to. */
  rate?: {
    unit: "requests";
    costPerRequest: string;
    scopes: {
      scope: string;
      keyedBy: string;
      perSecond: number;
      burst: number;
      appliesTo: ("browser" | "server")[];
    }[];
  };
  /** What a server credential may send in one /v1/batch. */
  serverBatch?: { maxEvents: number; maxBodyBytes: number; maxInflatedBytes: number };
  import?: Record<string, number | null>;
  lookalike?: Record<string, number | null>;
  /** Length and count limits of ids and keys; null = no cap of its own. */
  ids?: Record<string, number | null>;
  /** Present when the request carried a credential. */
  credential?: {
    type: "public_key" | "secret" | "bearer" | "source";
    keyId: string | null;
    scopes: string[];
    source: string | null;
    testMode: boolean;
    propertyId: string;
    environment: "dev" | "prod";
    policy: {
      version: number;
      schemaMode: string;
      piiMode: string;
      oversize: "reject" | "truncate";
    };
    rate: { scope: string; limit: number; remaining: number; resetSeconds: number }[];
  };
  [k: string]: unknown;
}

/** What GET /v1/whoami answers. */
export interface Whoami {
  keyType: "secret" | "public" | "token" | "source";
  /** null for a token that carries no key and for a source write key. */
  keyId: string | null;
  scopes: string[];
  orgId: string;
  propertyId: string;
  environment: "dev" | "staging" | "prod";
  testMode: boolean;
  /** The region of the edge that answered. */
  region: string;
  /** The region the property is pinned to; "" when it is not pinned. */
  dataRegion: string;
  plan: "free" | "growth" | "network" | "business" | "enterprise";
  quota: {
    accepted_events: WhoamiQuota;
    activation_calls: WhoamiQuota;
    dev_activation_calls: WhoamiQuota;
  };
  rateLimits: { eventsPerSecond: number; lookalikePerSecond: number };
  /** The edge's clock, RFC 3339. */
  serverTime: string;
  requestId: string;
}

/** What POST /v1/events/fates answers. */
export interface EventFates {
  events: EventFate[];
  /** The ids with no event, as you sent them. */
  unknown: string[];
  /** Stored id to the id you sent, for ids that were mapped to a v7. */
  clientIds: Record<string, string>;
  requestId?: string;
}

/** Window of GET /v1/events/counts: from, to, or the ids of two events, and the bucket size. */
export interface EventCountsOptions {
  /** Inclusive start (a Date or an RFC 3339 string); default 24 hours before `to`. */
  from?: Date | string;
  /** Exclusive end; default now. The window is at most 31 days. */
  to?: Date | string;
  /** The id (a UUIDv7) of an event whose time starts the window, instead of `from`. */
  fromId?: string;
  /** The id of an event whose time ends the window, that millisecond included, instead of `to`. */
  toId?: string;
  /** UTC hours (default) or days. */
  bucket?: "hour" | "day";
}

/** Events per fate status, as GET /v1/events/counts reports them. */
export type EventStatusCounts = Record<
  "queued" | "processed" | "stored" | "quarantined" | "failed" | "test" | "anonymous" | "dropped",
  number
>;

/** What GET /v1/events/counts answers: every bucket of the window, empty ones with zeros. */
export interface EventCounts {
  from: string;
  to: string;
  bucket: "hour" | "day";
  total: number;
  byStatus: EventStatusCounts;
  buckets: { start: string; total: number; byStatus: EventStatusCounts }[];
  /** Smallest and largest event id counted from live rows; null when there are none. */
  firstEventId: string | null;
  lastEventId: string | null;
  requestId?: string;
}

/** The query string of GET /v1/events/counts. */
function eventCountsQuery(o: EventCountsOptions): URLSearchParams {
  const q = new URLSearchParams();
  const time = (v: Date | string) => (v instanceof Date ? v.toISOString() : v);
  if (o.from) q.set("from", time(o.from));
  if (o.to) q.set("to", time(o.to));
  for (const k of ["fromId", "toId", "bucket"] as const) if (o[k]) q.set(k, o[k]);
  return q;
}

/** One code of GET /v1/rules: a `rule` of fields[] and warnings[], or a `reason` of a receipt or fate (EV-35). */
export interface RuleEntry {
  /** The code, or for a composite form its template such as `bot:ua:<token>`. */
  code: string;
  kind: "rule" | "reason" | "error";
  /** The component that produces the code. */
  origin: "edge" | "engine";
  /** Where it appears: receipt.reason, fate.reason, fields.rule, warnings.rule, error.code. */
  appliesTo: string[];
  statuses: string[];
  /** True when sending the same request again can succeed without a change. */
  retryable: boolean;
  action: "retry" | "fix_sender" | "fix_config" | "none";
  /** One sentence: what to do about it. */
  fix: string;
  /** A regular expression every code of a composite form matches. */
  pattern?: string;
  /** Old spellings of the code: no longer sent, found on receipts stored before the rename. */
  deprecatedAliases?: string[];
}

/** What GET /v1/rules answers (the whole list, or the one entry `code` resolves to). */
export interface Rules {
  /** Increments only when a code is removed or changes meaning; new codes are additive. */
  version: number;
  rules: RuleEntry[];
  requestId?: string;
}

/** The query string of GET /v1/events. */
function eventListQuery(o: EventListOptions): URLSearchParams {
  const q = new URLSearchParams();
  const time = (v: Date | string) => (v instanceof Date ? v.toISOString() : v);
  for (const k of ["status", "subject", "eventName", "reason", "source", "cursor"] as const)
    if (o[k]) q.set(k, o[k]);
  if (o.from) q.set("from", time(o.from));
  if (o.to) q.set("to", time(o.to));
  if (o.limit) q.set("limit", String(o.limit));
  return q;
}

/** What became of one event a waiting write carried: EventFate without its ids (EV-19). */
export interface ReceiptFate {
  /** queued when the time ran out before the engine consumed the event. */
  status: EventFate["status"];
  reason?: string;
  detail?: string[];
}

/** receipts.wait: the outcome of ?wait=processed. */
export interface WaitOutcome {
  /** true: every waited event left queued and the answer was a 200. */
  reached: boolean;
  waitedMs: number;
  /** busy: the edge was holding its maximum number of waiting requests and did not wait. */
  skipped?: "busy";
}

/** What a write with `wait: "processed"` resolves: the event's fate and the full receipts. */
export interface WaitedWrite extends WaitOutcome {
  /** The fate of the event; undefined when the edge did not accept it (read `receipts.events`). */
  fate: ReceiptFate | undefined;
  receipts: Receipts;
}

/**
 * Fields shared by the events of one batch or import, applied by the edge to each event that lacks
 * them (EV-20). subject, context and provenance merge one level deep (the event's keys win); the
 * rest are whole values (the event's value wins); a null in the event opts out. This client always
 * sends its own purposes and provenance, so use defaults for context, consentRef and sentAt.
 */
export interface BatchDefaults {
  subject?: Envelope["subject"];
  purposes?: string[];
  context?: Envelope["context"];
  /** Client clock at send time; the edge removes the clock skew from every occurredAt. */
  sentAt?: string;
  consentRef?: string;
  provenance?: Record<string, string>;
  test?: boolean;
}

/** A `rule` of a receipt's fields[] or warnings[]; every code is listed by GET /v1/rules (EV-35). */
export type FieldRule =
  | "required"
  | "uuid"
  | "uuid_v7"
  | "object"
  | "array"
  | "string"
  | "boolean"
  | "number"
  | "integer"
  | "json"
  | "rfc3339"
  | "enum"
  | "one_of"
  | "min_items_1"
  | "max_items"
  | "max_length"
  | "max_properties"
  | "max_depth"
  | "max_age"
  | "backfill_window"
  | "unknown_field"
  | "envelope_schema"
  | "partner_id_format"
  | "server_only"
  | "ip"
  | "gzip"
  | "readable"
  | "base64url_json"
  | "ndjson_or_events"
  | "identifier"
  | "shared_anonymous_id"
  | "no_stored_consent"
  | `profile.limit_reached:${string}`
  | "sensitive_dropped"
  | "field_dropped_purpose"
  | "unregistered_field"
  | "unknown_event"
  | `unknown_event:use_${string}`
  | "pii:email"
  | "pii:phone"
  | "pii:card"
  | "type:string"
  | "type:int"
  | "type:float"
  | "type:bool"
  | "type:decimal"
  | "type:timestamp"
  | "type:taxonomy_ref"
  | "type:money"
  | "type:quantity"
  | "type:duration"
  | "type:percent"
  | "type:country"
  | "type:url"
  | "type:item_ref"
  | "type:units"
  | "minimum"
  | "maximum"
  | "min_length"
  | "max_length"
  | "pattern"
  | "min_items"
  | "max_items"
  | "duration_rewritten"
  | "country_rewritten"
  | "item_ref:unknown"
  | "units:unregistered"
  | "base_currency_mismatch"
  | "type:enum"
  | "type:array"
  | "type:object"
  | `items_1_to_${string}`
  | "range_1_500"
  | "range_1_100"
  | "range_60_2592000"
  | "before_to"
  | "invalid_cursor"
  | "change_id"
  | "non_empty"
  | "type"
  | "json_object"
  | "anonymous_id"
  | "configured"
  | "visitor_match"
  | "invalid"
  | "known_key"
  | "known_property"
  | "known_connector"
  | "known_adapter"
  | "known_purpose"
  | "max_bytes"
  | "signature"
  | "adapter_payload"
  | "subject_form"
  | `required:${string}`
  | `${string}_payload`
  | "json_object_4k"
  | "allowed_origin"
  | "single_use"
  | "not_expired"
  | "valid_signature_and_audience"
  | "tcf_consent"
  | "known_key_and_origin";

/** The `reason` of a rejected or quarantined receipt (EV-35). */
export type ReceiptReason =
  | "no_subject"
  | "declined"
  | "opt_in_no_consent"
  | "consent_ref_unverified"
  | "bot:empty_user_agent"
  | "bot:short_user_agent"
  | "bot:browser_ua_without_browser_headers"
  | `bot:ua:${string}`
  | `bot:origin_score:${string}`
  | "policy:schema"
  | "invalid_envelope"
  | "server_only"
  /** Deprecated alias of server_only: only a receipt stored before the rename carries it. */
  | "identifiers_server_only"
  | "schema_rejected"
  | "pii_blocked";

/** The `reason` of an event's fate (EV-35). */
export type FateReason =
  | "no_subject"
  | "declined"
  | "opt_in_no_consent"
  | "consent_ref_unverified"
  | "bot:empty_user_agent"
  | "bot:short_user_agent"
  | "bot:browser_ua_without_browser_headers"
  | `bot:ua:${string}`
  | `bot:origin_score:${string}`
  | "policy:schema"
  | "schema:invalid_envelope"
  | "schema:unknown_schema"
  | "schema:schema_violation"
  | "schema:unknown_fields"
  | "schema:sensitive"
  | "schema:bad_timestamp"
  | "schema:bad_identifier"
  | "schema:identity_frozen"
  | "schema:transform_failed"
  | "consent:no_consent_signal"
  | "consent:withdrawn"
  | "consent:receipt_failed"
  | "consent:notice_version_changed"
  | "consent:not_granted"
  | "consent:denied"
  | "consent:member_policy"
  | "consent:gpc"
  | "consent:tombstoned"
  | "no_consent_signal"
  | "withdrawn"
  | "receipt_failed"
  | "notice_version_changed"
  | "not_granted"
  | "denied"
  | "member_policy"
  | "gpc"
  | "tombstoned"
  | "duplicate"
  | "not_stored"
  | "engine_failed";

/** One rejected field or one warning of a receipt. */
export interface ReceiptField {
  path: string;
  rule: FieldRule;
  message?: string;
}

/**
 * How the consent step judged an event (the edge OpenAPI schema ConsentView, CS-7): on the receipt
 * of every accepted event and dry run, and as `consent` of GET /v1/events/{id} and GET /v1/events.
 */
export interface ReceiptConsent {
  /** consent, region_default, claimed, or none (the event went to the anonymous lane). */
  basis: "consent" | "region_default" | "claimed" | "none";
  mode?: "opt_in" | "opt_out";
  /** The country and subdivision the event was judged in; absent when unknown. */
  country?: string;
  subdivision?: string;
  locationSource: string;
  /** The region policy row that applied (`*`, `US`, `CA-QC`, a group name) and whose it was. */
  policyRegion?: string;
  policyScope?: "property" | "org" | "builtin";
  policyUpdatedAt?: string;
  gpc: boolean;
  dnt?: boolean;
  /** Present when the person's last region and this event's region are different regions. */
  strictestOf?: string[];
  kept: { purpose: PurposeName; basis: string }[];
  /** Purposes taken off the event, each with why (also the engine's later denials on a fate). */
  removed: { purpose: PurposeName; reason: string }[];
}

/** What happened to one event of a write (the edge OpenAPI schema Receipt). */
/** The options of `events.retract` (MK-68). */
export interface RetractOptions {
  /** The id of the event that takes its place, kept with the retraction. */
  replacedBy?: string;
  /** Why, up to 200 characters; kept on the deletion record. */
  reason?: string;
}

/** What `events.retract` answers for one id. */
export interface RetractResult {
  id: string;
  /** true when the event was stored and is now gone (or already was retracted). */
  retracted: boolean;
  /** The event's status when it is not retracted (`quarantined`, `dropped` ...). */
  status?: string;
  replacedBy?: string;
  /** What was rebuilt: subjects, usage hours, attribution rows ... */
  recompute?: Record<string, unknown>;
  requestId?: string;
}

export interface Receipt {
  index: number;
  id?: string;
  clientId?: string;
  status:
    | "accepted"
    | "quarantined"
    | "duplicate"
    | "test"
    | "rejected"
    | "valid"
    | "anonymous"
    | "sampled"
    | "overBudget"
    | "held"
    | "replaced"
    | "revised"
    | "retracted";
  /** What became of each party of an event that names several (MK-63); absent for one subject. */
  parties?: PartyReceipt[];
  /** `retracted`: the id of the event that took its place (the replacedBy of the retraction), when one was named. */
  replacedBy?: string;
  /** `revised`: the revision this receipt stands for. */
  revision?: number;
  /** `agent`: software acting for a person (declared actor.kind agent, or a listed User-Agent). */
  class?: "agent";
  /** false when the event is not the customer acting (a non-person actor, or interactive false). */
  interactive?: false;
  /**
   * rejected: invalid_envelope, server_only (an old receipt may say identifiers_server_only), schema_rejected or pii_blocked. duplicate:
   * dedupe_key (the same dedupeKey as an earlier event) or other_property (the id was first used
   * under another property of the organization); absent when the same id came before.
   */
  reason?: string;
  /** duplicate: the id of the first event it repeats (its own id when the same eventId came before). */
  duplicateOf?: string;
  /** duplicate: when the edge first received the event it repeats (RFC 3339). */
  firstReceivedAt?: string;
  /**
   * duplicate: whether the body equals the first one's (eventId, sentAt and test are not compared).
   * false means the first body stays and yours is ignored. Absent when the first body is unknown.
   */
  payloadMatches?: boolean;
  canonicalName?: string;
  /**
   * The share of events like this one the property's sampling rules keep (0 < rate < 1): on a
   * `sampled` receipt the rate it was dropped at, on a kept one the rate it stands for (the stored
   * event carries it and analytics weights counts by 1/sampleRate). Set by the edge; a value sent
   * in the envelope is cleared. Absent when every event is kept.
   */
  sampleRate?: number;
  fields?: ReceiptField[];
  warnings?: ReceiptField[];
  /** The purposes the event carries after the consent step, short names. */
  purposes?: PurposeName[];
  /** Where they came from. */
  purposesSource?: "claimed" | "stored" | "region_default";
  skewMs?: number;
  occurredAtClamped?: boolean;
  /** The 1-based physical line of the row in an NDJSON import (blank lines counted); absent for a JSON body. */
  line?: number;
  /** What the event may trigger: all, profile_only or none. Imported events default to profile_only. */
  effects?: Effects;
  /** Dry run: what the event's effects keep it out of ("destinations" when it is not effects all). */
  effectsOff?: "destinations"[];
  /** How old the event was on arrival: receivedAt minus occurredAt, in seconds (EV-25). */
  ageSeconds?: number;
  /** The event is older than the property's late-event rule allows; history on the backfill lane is not late. */
  late?: boolean;
  /** What the late-event rule kept the event out of. */
  skipped?: ("journeys" | "destinations")[];
  wouldBe?: string;
  /** Dry run: the engine's verdict (outcome, transformations, schema, resulting attributes). */
  engine?: DryRunEngine;
  /** Dry run: what the consent step would decide (EV-24). */
  engineConsent?: DryRunConsent;
  /**
   * Why the event kept or lost purposes: where it was judged, which policy row, which basis (CS-7).
   * On a dry run it also carries the person-level case, the
   * receipt that governs (server keys only) and the purposes the ledger allows (EV-86).
   */
  consent?: ReceiptConsent & {
    case?: ConsentCase;
    governingReceipt?: GoverningReceipt | null;
    purposesAllowed?: PurposeName[];
  };
  /** Dry run with a server key: what identity would do (EV-24). Never sent to a public key. */
  identity?: DryRunIdentity;
  /** Present on a write that waited (EV-19). */
  fate?: ReceiptFate;
  /** Opens this event in the dashboard debugger: why it was applied, dropped or refused (DX-95). */
  traceUrl?: string;
  [k: string]: unknown;
}

/** The engine's dry-run verdict; the consent and identity blocks are lifted to the receipt. */
export interface DryRunEngine {
  outcome: "accept" | "quarantine" | "drop";
  quarantineReason?: string | null;
  [k: string]: unknown;
}

/** What the engine's consent step would decide for a dry-run event. A prediction at that instant. */
export interface DryRunConsent {
  /** drop: no purpose survives, so the event would be consumed and not stored. */
  decision: "allow" | "partial" | "drop" | "unknown";
  /** allowed, no_consent_signal, withdrawn, receipt_failed, notice_version_changed, not_granted, denied, member_policy, gpc, or the anonymous-lane reason. */
  reason: string;
  /** "anonymous" when the edge's consent lane held the event back. */
  lane?: "anonymous";
  purposesKept?: PurposeName[];
  purposesDropped?: { purpose: PurposeName; reason: string }[];
  /** The stored consent record the decision used; null when none is stored. */
  receiptId?: string | null;
  consentStatus?: "known" | "withdrawn" | "unknown" | "cmp_down";
  jurisdiction?: "opt_in" | "opt_out" | "unknown";
  gpc?: boolean;
  reconsentRequired?: boolean;
  deleteRequired?: boolean;
  networkEligible?: boolean;
}

/** An identity key as the profile API shows it. */
export interface DryRunKey {
  kind: "anonymous_id" | "account_id" | "contact_token" | "tenant_contact" | "network_id";
  value: string;
}

/**
 * What identity would do with a dry-run event, server keys only. `wouldMerge` is an array because one
 * identify can bridge more than two profiles. `skipped` is set when no identity step would run.
 */
export interface DryRunIdentity {
  skipped?: "consent_drop" | "quarantine" | "policy_unavailable";
  /** The existing profile the event would land on; null when a new one would be created. */
  profileId?: string | null;
  wouldCreate?: boolean;
  wouldLink?: DryRunKey[];
  wouldMerge?: {
    from: string;
    into: string;
    eventsMoved: number;
    fromWasGuest: boolean;
    method:
      | "property_id"
      | "account_id"
      | "contact_token"
      | "tenant_contact"
      | "external_id"
      | "network_handoff";
  }[];
  conflict?: { reason: string; key?: DryRunKey; profiles: string[] } | null;
  frozen?: boolean;
  rulesVersion?: number;
}

/** The nine counters of a 202; every one is always present. */
export interface ReceiptCounters {
  accepted: number;
  quarantined: number;
  duplicate: number;
  test: number;
  rejected: number;
  valid: number;
  anonymous: number;
  sampled: number;
  overBudget: number;
}

/** The 202 body of every edge write route (the edge OpenAPI schema Receipts). */
export interface Receipts extends ReceiptCounters {
  dryRun: boolean;
  /** The version of the property's event policy the edge judged these events by (0 = no saved policy). */
  policyVersion: number;
  /**
   * true when every event of the request was a duplicate: a retry of a request that already landed
   * (the response header Idempotent-Replayed says the same). Never true for a dry run.
   */
  replayed: boolean;
  /** How many duplicates carry a body that differs from the first one; absent when 0. */
  payloadMismatches?: number;
  /** Events held at a hard cap (receipt status `held`): count them as accepted, do not resend. Absent when none. */
  held?: number;
  /** With `held`: when held events are deleted if the organization has not upgraded. */
  heldUntil?: string;
  /** With `held`: the meter at its cap. */
  meter?: "accepted_events";
  /** With `held`: the organization's billing page. */
  upgradeUrl?: string;
  note?: string;
  warnings: { eventId: string; path: string; rule: string }[];
  events: Receipt[];
  requestId: string;
  /** Present on a write that waited (EV-19). */
  wait?: WaitOutcome;
  /** POST /v1/import: the run's importId, when one was sent. */
  importId?: string;
  /** POST /v1/import: the run's default effects. */
  effects?: Effects;
}

const COUNTERS = [
  "accepted",
  "quarantined",
  "duplicate",
  "test",
  "rejected",
  "valid",
  "anonymous",
  "sampled",
  "overBudget",
] as const satisfies readonly (keyof ReceiptCounters)[];

/** Options of the explicit batch and import calls. */
export interface BatchOptions {
  /** All or nothing (?atomic=1): one rejected event fails the call with a 400 and nothing is stored. */
  atomic?: boolean;
  /**
   * importEvents only: what every event without its own `effects` may trigger. Default
   * "profile_only": history updates profiles, audiences and analytics and sends nothing. "all"
   * makes the import behave like live traffic.
   */
  effects?: Effects;
  /**
   * importEvents only (?dryRun=1): run every check and store nothing. The result counts `valid`
   * and `rejected` rows and lists the rejected ones in `errors`; nothing is imported.
   */
  dryRun?: boolean;
  /**
   * importEvents only: a label for the run, stamped on every event as provenance.importId
   * (at most 256 characters), so the events of one import can be found again.
   */
  importId?: string;
  /**
   * importEvents only: gzip the request bodies. Default: bodies over 64 KiB are gzipped (unless
   * the client was built with `compress: false`); `true` gzips every body, `false` none.
   */
  gzip?: boolean;
  /** Fields the events share, sent once (EV-20). */
  defaults?: BatchDefaults;
}

/** One import row that was not accepted as sent (ImportResult.errors). */
export interface ImportRowError {
  /** The row's position in the `events` array passed to importEvents (0-based). */
  index: number;
  /** The id the row was sent under (the one you gave, else the derived one). */
  id?: string;
  status: Receipt["status"];
  /** For example invalid_envelope, schema_rejected, pii_blocked, policy:schema. */
  reason?: string;
  /** What is wrong, by path, as the edge reported it (`events[<chunk row>].<path>`). */
  fields: ReceiptField[];
}

/** The imported events of an organisation that the engine has not processed yet (GET /v1/import/status). */
export interface ImportStatus {
  /** Imported events waiting for the engine. */
  queued: number;
  /** When the oldest of them was queued (RFC 3339); null when none waits. */
  oldestQueuedAt: string | null;
  /** Imported events the engine finished in the last 60 seconds. */
  processedLastMinute: number;
  /** `queued` at that pace, in seconds; 0 when nothing waits, null when nothing was processed in the last minute. */
  estimatedSecondsToDrain: number | null;
  requestId?: string;
}

/** What an import answer says about the organisation's events bucket (RateLimit-* with scope=import_events). */
interface ImportPace {
  remaining: number;
  rate: number;
}

type ImportChunkAnswer = Partial<ReceiptCounters> & {
  replayed?: boolean;
  payloadMismatches?: number;
  events?: Receipt[];
  /** The run this request joined or opened (EV-97). */
  importId?: string;
};

/** Times one import chunk is sent again after a 429 before the error is thrown. */
const IMPORT_RETRIES = 10;
/** The same for one bulk consent request (CS-20). */
const CONSENT_RETRIES = 10;

/** The events bucket from an import answer's headers; undefined when the edge counts requests only. */
function importPace(h: Headers): ImportPace | undefined {
  if (!/(^|;)\s*scope=import_events\b/.test(h.get("ratelimit-policy") ?? "")) return undefined;
  const rate = Number(h.get("ratelimit-limit"));
  const remaining = Number(h.get("ratelimit-remaining"));
  return Number.isFinite(rate) && Number.isFinite(remaining) ? { remaining, rate } : undefined;
}

/**
 * Result of importEvents: the counters of every chunk added up; skipped = events whose purpose
 * is not in this client's consent.
 */
export interface ImportResult extends ReceiptCounters {
  skipped: number;
  /** true for a dry run (`dryRun: true`): nothing was stored; absent otherwise. */
  dryRun?: true;
  /**
   * Every row that was not taken as sent (status rejected, quarantined, anonymous, sampled or
   * overBudget; duplicates are counted in `duplicate`, not listed), across all chunks, in row
   * order. `index` is the row's position in the array you passed.
   */
  errors: ImportRowError[];
  /** true when at least one chunk was sent and every chunk was entirely duplicates: a re-run of an import that already landed. */
  replayed: boolean;
  /** Duplicates whose body differs from the first one, added up over the chunks. */
  payloadMismatches: number;
  /**
   * `importEvents(events, { importId }): ImportResult.importId` is the run the events were stored under
   * (EV-97): the `importId` you passed, else the run the first
   * chunk opened (every later chunk joins it). `bivrotha imports get`, `GET /imports/{id}` and
   * `DELETE /imports/{id}` take it. Absent for a dry run or when nothing was sent.
   */
  importId?: string;
}

/**
 * One subject's trait write in `traitsBatch` (EV-75).
 * @since unreleased
 */
export interface TraitRow extends TraitOps {
  /** Who the traits are for: an accountId, or an anonymousId (an accountId alone is stored under itself). */
  subject: { accountId?: string; anonymousId?: string };
  /** The traits to set; a null removes one. */
  traits?: Props;
  /** When the values held; default the time of the request. An older value never replaces a newer trait. */
  occurredAt?: string | Date;
  /** Makes a re-run of the row a duplicate. */
  eventId?: string;
}

/**
 * Options of `traitsBatch`.
 * @since unreleased
 */
export interface TraitsBatchOptions {
  /** The purpose of every row, default analytics. */
  purpose?: Purpose;
  /** All or nothing per chunk of 1000 rows. */
  atomic?: boolean;
  /** What a row may trigger beyond the profile: "all" makes the rows behave like live traffic. */
  effects?: Effects;
}

/** The body row of POST /v1/traits/batch for one {@link TraitRow}; throws a RangeError on a bad row. */
function traitBatchRow(r: TraitRow): Record<string, unknown> {
  const { accountId, anonymousId } = r.subject ?? {};
  if (!accountId && !anonymousId)
    throw new RangeError("traitsBatch: every row needs subject.accountId or subject.anonymousId");
  return {
    subject: {
      ...(accountId ? { accountId } : {}),
      ...(anonymousId ? { propertyIdScoped: anonymousId } : {}),
    },
    ...(r.traits ? { attributes: r.traits } : {}),
    ...traitOpFields(r),
    ...(r.occurredAt
      ? { occurredAt: r.occurredAt instanceof Date ? r.occurredAt.toISOString() : r.occurredAt }
      : {}),
    ...(r.eventId ? { eventId: r.eventId } : {}),
  };
}

/** Receipt statuses of an import row that are not errors: stored, would be stored, or a re-run. */
const IMPORT_OK: ReadonlySet<Receipt["status"]> = new Set([
  "accepted",
  "valid",
  "test",
  "duplicate",
]);

const atomicQuery = (o: BatchOptions): string => (o.atomic ? "?atomic=1" : "");
const importQuery = (o: BatchOptions): string => {
  const q = new URLSearchParams();
  if (o.atomic) q.set("atomic", "1");
  if (o.effects) q.set("effects", o.effects);
  if (o.dryRun) q.set("dryRun", "1");
  if (o.importId) q.set("importId", o.importId);
  const s = q.toString();
  return s ? `?${s}` : "";
};
const defaultsBody = (o: BatchOptions) => (o.defaults ? { defaults: o.defaults } : {});

/** The query of a waiting write. */
const eventWaitQuery = (o: WaitOptions): string =>
  `?wait=processed${o.timeoutMs ? `&timeoutMs=${o.timeoutMs}` : ""}`;

/** Extra request time a waiting write is given on top of the client's timeout. */
const waitExtraMs = (o: WaitOptions): number => o.timeoutMs ?? 2000;

/**
 * The server client. Fail-closed on consent: nothing leaves without a granted purpose.
 * `E` types track() from your tracking plan.
 */
/**
 * Unset options come from BIVROTHA_API_KEY, BIVROTHA_PROPERTY_ID, BIVROTHA_EDGE_URL and
 * BIVROTHA_API_URL (NET_* still work), the same variables the CLI and MCP server read.
 */
export function withEnvDefaults(o: ClientOptions): ClientOptions {
  const out: ClientOptions = { ...o };
  const apiKey = envDefault("API_KEY");
  const propertyId = envDefault("PROPERTY_ID");
  const baseUrl = envDefault("EDGE_URL");
  const managementUrl = envDefault("API_URL");
  if (out.apiKey === undefined && !out.clientId && apiKey) out.apiKey = apiKey;
  if (out.propertyId === undefined && propertyId) out.propertyId = propertyId;
  if (out.baseUrl === undefined && out.region === undefined && baseUrl) out.baseUrl = baseUrl;
  if (out.managementUrl === undefined && managementUrl) out.managementUrl = managementUrl;
  if (out.test === undefined && envTest()) out.test = true;
  return out;
}

/** The scopes of a group-bound token (MK-8). */
export type GroupTokenScope =
  | "group:read"
  | "group:relationship"
  | "group:relationship:write"
  | "group:analytics"
  | "group:audiences"
  | "group:recommend";

/** An amount of money: `amount` is a decimal string. */
export interface GroupMoney {
  currency: string;
  amount: string;
}

/** One line of a group export (MK-13): the manifest, a row of a table, or the closing line. */
export type GroupExportLine =
  | { manifest: Record<string, unknown> & { format: string; groupId: string } }
  | { table: string; row: Record<string, unknown> }
  | { done: true; counts: Record<string, number>; sha256: string };

/** One benchmark of a group (GET /v1/groups/{group}/benchmarks): its standing among the groups of its kind. */
export interface GroupBenchmark {
  name: string;
  metric: string;
  day?: string;
  status: "ok" | "cohort_too_small" | "no_value" | "opted_out";
  cohort?: Record<string, string>;
  /** Groups in the cohort, rounded down to a multiple of 5. */
  groups?: number;
  quartiles?: { p25: number; p50: number; p75: number };
  own?: { value: number; percentile: number | null };
}
export interface GroupBenchmarks {
  groupId: string;
  benchmarks: GroupBenchmark[];
}

/** One person's relationship with one group (GET /v1/groups/{group}/subjects/{subject}). */
export interface GroupSubject {
  groupId?: string;
  /** The subject, echoed exactly as sent. */
  subject: string;
  known: boolean;
  purpose?: string;
  access?: { allowed: boolean; reason?: string };
  firstSeen?: string | null;
  lastSeen?: string | null;
  events30d?: number;
  items?: {
    viewed: { itemId: string; count: number; lastAt: string | null }[];
    saved: { itemId: string; count: number; lastAt: string | null }[];
  };
  offers?: { count: number; lastAt: string | null };
  orders?: { count: number; firstAt: string | null; lastAt: string | null };
  spend?: GroupMoney[];
  returns?: { count: number; refunded: GroupMoney[] };
  messages?: { count: number; lastAt: string | null };
  categories?: { value: string; viewed: number; bought: number }[];
  brands?: { value: string; viewed: number; bought: number }[];
  audiences?: { id: string; name: string }[];
  traits?: Record<string, unknown>;
}

/** What imports.sendRows answers: the counts of the chunk and where the run's cursor is now. */
export interface ImportRowsAnswer {
  importId: string;
  read: number;
  accepted: number;
  duplicate: number;
  quarantined: number;
  rejected: number;
  anonymous: number;
  skipped: number;
  dryRun: boolean;
  cursorRow: number;
  events: unknown[];
  requestId?: string;
}

/** What imports.complete answers. */
export interface ImportCompleteAnswer {
  importId: string;
  status: string;
  dryRun: boolean;
  rows: { read: number };
  requestId?: string;
}

export class Bivrotha<E extends EventMap = RegisteredEvents> {
  readonly #c: Core;
  readonly #s: ChildState;

  constructor(opts: ClientOptions = {}) {
    const child = nextChild;
    nextChild = undefined;
    const core = child?.[0];
    const state = child?.[1];
    const o = core ? opts : withEnvDefaults(opts);
    if (!core) {
      if (!o.disabled && !o.apiKey && !(o.clientId && o.clientSecret)) {
        throw new Error("apiKey or clientId+clientSecret required");
      }
      // The edge only accepts a bvk_ secret with its property id (X-Bivrotha-* headers).
      if (o.apiKey?.startsWith("bvk_") && !o.propertyId) {
        throw new Error("propertyId is required with a bvk_ apiKey");
      }
      // Credential kind by prefix (DX-11): a server SDK takes a bvk_ secret key. Never prints the key.
      if (o.apiKey && !o.apiKey.startsWith("bvk_")) {
        const msg = "bivrotha: apiKey: expected a bvk_ secret key";
        if (o.logger?.warn) o.logger.warn(msg);
        else console.warn(msg);
      }
      for (const p of o.consent ?? []) purposeWire(p);
    }
    if (!core && o.test && !o.disabled) {
      const msg =
        "bivrotha: test mode is on; events are validated but never reach profiles, destinations or billing";
      if (o.logger?.warn) o.logger.warn(msg);
      else console.warn(msg);
    }
    this.#c = core ?? new Core(o);
    this.#s = state ?? { consent: o.consent, subject: {}, context: undefined };
  }

  /**
   * This SDK against the version guidance of the remote config (`sdkVersions`): `ok`,
   * `update_recommended` or `below_min_supported`, with the limits. `ok` until the config has
   * loaded. The SDK itself only logs once and keeps sending.
   */
  sdkStatus(): SdkStatus {
    return this.#c.sdkStatus();
  }

  /** Resolves once the first remote config load has finished (a kill switch then applies to queued events). */
  configReady(): Promise<void> {
    return this.#c.configReady();
  }

  /**
   * The rate-limit state the edge reported on its last answer: the tightest bucket's capacity, what
   * is left, seconds to full and its scope. Undefined before the first call or when no header came.
   */
  get rateLimit(): RateLimitInfo | undefined {
    return this.#c.lastRateLimit;
  }

  /**
   * Call it for every limit the edge enforces (GET /v1/limits) and, because the request carries this
   * client's credential, `credential`: its scopes, mode, event policy (`oversize`) and how much of each
   * rate bucket is left. Read once and kept for the life of the client; a wrong key rejects with a 401.
   * Reading takes nothing from a bucket. A `flushAt` above 100 is kept to `serverBatch.maxEvents`.
   *
   * Read as a property it also holds what the edge reported on its last answer: `rateLimit` (the
   * tightest rate-limit bucket), for a server credential `quota` (the plan's monthly limit, what is
   * left and when it resets) and `notice` (Bivrotha-Notice: a gate, limit or price announced for a
   * later day that touches the call). Each is undefined until an answer carried it. Runs such as
   * `importEvents` and `aliasBatch` wait for `rateLimit.resetSeconds` when the bucket is empty.
   */
  get limits(): (() => Promise<EdgeLimits>) & {
    readonly rateLimit?: RateLimitInfo;
    readonly quota?: QuotaInfo;
    readonly notice?: NoticeInfo[];
  } {
    const c = this.#c;
    return Object.defineProperties(() => c.limits(), {
      rateLimit: { get: () => c.lastRateLimit, enumerable: true },
      quota: { get: () => c.lastQuota, enumerable: true },
      notice: { get: () => c.lastNotice, enumerable: true },
    });
  }

  /** A client for one visitor's choice. Shares the queue, token and caches with this one. */
  withConsent(purposes: readonly Purpose[]): Bivrotha<E> {
    for (const p of purposes) purposeWire(p);
    return this.#child({ ...this.#s, consent: purposes });
  }

  /** A client bound to one request: consent, default subject and end-user context (IP, UA, page). */
  forRequest(r: {
    consent?: readonly Purpose[];
    subject?: Subject;
    context?: Context;
    /** The request's W3C `traceparent`, attached to every event tracked through the returned client. */
    traceparent?: string;
  }): Bivrotha<E> {
    for (const p of r.consent ?? []) purposeWire(p);
    return this.#child({
      consent: r.consent ?? this.#s.consent,
      subject: { ...this.#s.subject, ...r.subject },
      context: r.context ?? this.#s.context,
      traceparent: validTraceparent(r.traceparent) ?? this.#s.traceparent,
    });
  }

  /**
   * The same client contract the browser and React Native clients have (`BivrothaClient`, DX-44),
   * for one visitor: the subject is bound, so `flag(key)` is `flag(key, subject)`, `track(name,
   * attrs)` sends for that subject and `consent` is what the visitor granted. `setConsent(purposes)`
   * rebinds this same object to the new list (events already queued keep theirs). `on` has nothing
   * to watch on a server and returns an unsubscriber that does nothing. The subject-per-call
   * methods of this class are unchanged: they are the server shape.
   */
  client(r: {
    subject: Subject;
    consent: readonly Purpose[];
    context?: Context;
  }): BivrothaClient<E> {
    const subjectId = r.subject.accountId ?? r.subject.anonymousId;
    let bound = this.forRequest({
      consent: r.consent,
      subject: r.subject,
      ...(r.context ? { context: r.context } : {}),
    });
    const track = async (event: string, attrs?: Props, opts?: SendOptions): Promise<void> => {
      await bound.track(
        event as keyof E & string,
        (attrs ?? {}) as E[keyof E & string],
        r.subject,
        opts,
      );
    };
    return {
      track: track as unknown as BivrothaClient<E>["track"],
      identify: async (ids, traits) => {
        await bound.identify({
          ...r.subject,
          accountId: ids.accountId,
          // the shared client contract types traits loosely; the app's trait plan applies at its callers
          ...(traits ? { traits: traits as RegisteredTraits } : {}),
        });
      },
      alias: async (previousId) => {
        if (!r.subject.accountId) throw new TypeError("client().alias needs subject.accountId");
        await bound.alias(previousId, r.subject.accountId);
      },
      group: async (groupId, traits) => {
        await bound.group(groupId, traits ?? {}, r.subject);
      },
      flag: (key, o) => bound.flag(key, subjectId, { ...o }),
      flagValue: (key, fallback, o) => bound.flagValue(key, subjectId, fallback, { ...o }),
      features: async (patterns) =>
        subjectId ? bound.features(subjectId, patterns, { purpose: "personalization" }) : {},
      recommend: async (o) => {
        if (!bound.allowed("personalization")) return [];
        const res = await bound.recommend({ ...o, ...(subjectId ? { subject: subjectId } : {}) });
        return res.items as unknown as Array<{ id: string; score?: number }>;
      },
      setConsent: (purposes) => {
        bound = this.forRequest({
          consent: purposes,
          subject: r.subject,
          ...(r.context ? { context: r.context } : {}),
        });
      },
      consentState: () =>
        Object.fromEntries(
          PURPOSES.map((p) => [p, bound.allowed(p) ? "granted" : "denied"] as const),
        ),
      on: () => () => {},
      flush: () => bound.flush(),
      reset: () => {},
    };
  }

  #child(state: ChildState): Bivrotha<E> {
    nextChild = [this.#c, state];
    return new Bivrotha<E>(this.#c.o);
  }

  /** The purposes this client may send for, short form. */
  get purposes(): readonly PurposeName[] {
    return (this.#s.consent ?? []).map((p) => purposeName(p)).filter((p): p is PurposeName => !!p);
  }

  /** Whether this client may send for the purpose. "inherit" always may: the edge applies stored consent. */
  allowed(p: Purpose | "inherit" = "analytics"): boolean {
    if (p === "inherit") return true;
    const want = purposeName(p);
    return !!want && !!this.#s.consent?.some((c) => purposeName(c) === want);
  }

  /** Short-lived JWT via OAuth2 client credentials, cached until 30s before expiry. */
  token(): Promise<string> {
    return this.#c.token();
  }

  #envelope(
    event: string,
    props: Props,
    who: Subject,
    o: SendOptions & TraitOps,
    ids: Identifier[] = [],
    groupSubject?: string,
  ): Envelope {
    const id = o.eventId ?? uuid7();
    const s = groupSubject ? {} : { ...this.#s.subject, ...who };
    if (s.external) {
      if (s.accountId || s.anonymousId)
        throw new RangeError("subject.external stands alone: drop accountId and anonymousId");
      const { namespace, id } = s.external;
      if (!namespace || !id) throw new RangeError("subject.external needs a namespace and an id");
    }
    if (!groupSubject && !o.parties?.length && !s.anonymousId && !s.accountId && !s.external)
      this.#c.warnNoSubject(event);
    const identifiers = [...(s.identifiers ?? []), ...ids];
    const c = o.context ?? this.#s.context;
    const ctx = c && {
      ...(c.page?.url ? { pageUrl: c.page.url } : {}),
      ...(c.page?.referrer ? { referrer: c.page.referrer } : {}),
      ...(c.userAgent ? { userAgent: c.userAgent } : {}),
      ...(c.locale ? { locale: c.locale } : {}),
      ...(c.timezone ? { timezone: c.timezone } : {}),
      ...(c.ip ? { ip: c.ip } : {}),
      ...typedContext(c),
      ...(c.country ? { country: c.country } : {}),
      ...(c.country && c.subdivision ? { subdivision: c.subdivision } : {}),
      ...(c.gpc ? { gpc: true } : {}),
    };
    const at = o.occurredAt ?? new Date();
    const traceparent = pickTraceparent(o.traceparent, this.#s.traceparent);
    const actor = o.actor ?? this.#c.o.actor;
    const pin = o.schemaVersion ?? this.#c.o.schemaVersions?.[event];
    checkSeq(o.seq);
    return {
      eventId: id,
      eventName: event,
      ...(pin !== undefined && Number.isInteger(pin) && pin > 0 ? { schemaVersion: pin } : {}),
      ...(o.dedupeKey ? { dedupeKey: o.dedupeKey } : {}),
      occurredAt: typeof at === "string" ? at : at.toISOString(),
      // The anonymous id only when there is one: with accountId alone the edge stores the event
      // under the account, and an event id must never stand in for a subject.
      subject: groupSubject
        ? { groupId: groupSubject }
        : {
            ...(s.anonymousId ? { propertyIdScoped: s.anonymousId } : {}),
            ...(s.accountId ? { accountId: s.accountId } : {}),
            ...(s.external ? { external: s.external } : {}),
            ...(s.ageBand ? { ageBand: s.ageBand } : {}),
            ...(identifiers.length ? { identifiers } : {}),
          },
      ...(o.purpose === "inherit" ? {} : { purposes: [purposeWire(o.purpose ?? "analytics")] }),
      ...(o.consentRef ? { consentRef: o.consentRef } : {}),
      ...(o.effects && o.effects !== "all" ? { effects: o.effects } : {}),
      ...(o.groupId ? { groupId: o.groupId } : {}),
      ...(o.groups && Object.keys(o.groups).length ? { groups: o.groups } : {}),
      ...(o.excludeFrom?.length ? { excludeFrom: o.excludeFrom } : {}),
      ...(o.parties?.length ? { parties: o.parties.map(partyWire) } : {}),
      ...(o.seq !== undefined ? { seq: o.seq } : {}),
      ...(o.revision !== undefined ? { revision: checkRevision(o.revision) } : {}),
      ...traitOpFields(o),
      ...(ctx && Object.keys(ctx).length ? { context: ctx } : {}),
      attributes: o.detection ? { ...props, detection: o.detection } : props,
      provenance: { sdk: SDK_NAME, sdkVersion: SDK_VERSION },
      ...(traceparent ? { traceparent } : {}),
      ...(actor ? { actor } : {}),
      ...(o.interactive === false ? { interactive: false as const } : {}),
    };
  }

  #prepare(e: Envelope): Envelope | undefined {
    const out = this.#c.o.beforeSend ? this.#c.o.beforeSend(e) : e;
    return out ?? undefined;
  }

  #check(event: string, props: Props): void {
    const plan = this.#c.o.trackingPlan;
    const mode = this.#c.validate;
    if (!plan || !mode) return;
    const problems = checkEvent(plan, event, props);
    if (!problems.length) return;
    const fields = problems.map((p) => ({ path: p.split(":")[0] ?? "", rule: p }));
    const err = new BivrothaError(
      0,
      `event "${event}" breaks the tracking plan: ${problems.join("; ")}`,
      "invalid_event",
      fields,
    );
    if (mode === "throw") throw err;
    if (this.#c.o.logger?.warn) this.#c.o.logger.warn(err.message, problems);
    else console.warn(err.message);
  }

  #opts(o: Purpose | SendOptions | undefined): SendOptions {
    return typeof o === "string" ? { purpose: o } : (o ?? {});
  }

  /**
   * Queues an event; it is sent in the next batch. Resolves false (nothing queued) when the purpose
   * is not consented. Send failures go to onError; call flush() before a serverless function returns.
   */
  async track<K extends keyof E & string>(
    event: K,
    props: E[K],
    who: Subject | undefined,
    opts: WaitOptions,
  ): Promise<WaitedWrite | false>;
  async track<K extends keyof E & string>(
    event: K,
    props: E[K],
    who?: Subject,
    opts?: Purpose | SendOptions,
  ): Promise<boolean>;
  async track<K extends keyof E & string>(
    event: K,
    props: E[K],
    who: Subject = {},
    opts?: Purpose | SendOptions,
  ): Promise<boolean | WaitedWrite> {
    const o = this.#opts(opts);
    if (!this.allowed(o.purpose)) return false;
    this.#check(event, props);
    if (o.wait) return this.#direct(ROUTES.events, event, props, who, o);
    if (this.#c.o.disabled) return true;
    if (o.replace) {
      const r = await this.events.replace(o.eventId ?? "", event, props, who, o);
      return r !== null;
    }
    const e = this.#prepare(this.#envelope(event, props, who, o));
    if (e) this.#c.enqueue(e);
    return true;
  }

  /**
   * Feedback on generated suggestions (MK-93): a draft, a price or a reply your product wrote for a
   * person. Send `shown` when it is displayed, one of `accepted`, `edited` or `rejected` for what
   * they did, and `converted` when it led to an outcome, all with the same `suggestionId`. Send what
   * changed (`fields`, `editDistance`), never the text. Resolves false when the purpose is not
   * consented. Personalisation > Suggestions reports the rates per feature, model and variant.
   *
   * @since unreleased
   */
  get suggestions(): SuggestionFeedback<Subject, Purpose | SendOptions> {
    const send =
      (event: string) =>
      (p: SuggestionProps, who?: Subject, opts?: Purpose | SendOptions): Promise<boolean> =>
        this.track(event as never, suggestionAttrs(p) as never, who, opts);
    return {
      shown: send("suggestion_shown"),
      accepted: send("suggestion_accepted"),
      edited: send("suggestion_edited"),
      rejected: send("suggestion_rejected"),
      converted: send("suggestion_converted"),
    };
  }

  /**
   * Records that money went back for an order (EV-105, EV-106): a `refund` event naming the order, so
   * the revenue report, experiments and lifetime value are net of it. With no `amount`, everything
   * the purchase has left is refunded. `refundId` makes it once-only: the event id is derived from
   * the order and the id, so a retry from any system is one refund (the edge answers `duplicate`).
   * Throws a TypeError on a bad order id, kind or amount. Resolves false (nothing queued) when this
   * client may not send for the purpose.
   */
  async refund(
    input: RefundInput,
    who: Subject = {},
    opts?: (Purpose | SendOptions) & { refundId?: string },
  ): Promise<boolean> {
    const o: SendOptions & { refundId?: string } =
      typeof opts === "string" ? { purpose: opts } : (opts ?? {});
    const { refundId, ...send } = o;
    if (refundId !== undefined && (refundId === "" || refundId.length > 128))
      throw new TypeError("refund: refundId is 1 to 128 characters");
    const attrs = refundAttrs(input) as E[keyof E & string];
    const eventId =
      send.eventId ?? (refundId ? eventIdFrom("refund", input.orderId, refundId) : undefined);
    return this.track("refund" as keyof E & string, attrs, who, {
      ...send,
      ...(eventId ? { eventId } : {}),
    });
  }

  /**
   * Records a touch of a declared touch type (MK-53): a `touch` event naming the type and the id of
   * a partner, a referral or affiliate code, a creator link. Attribution credits it like a marketing
   * touch for the type's lookback, and the person's first touch of the type is kept as the traits
   * `acquired.<type>.id`. The id is at most 256 characters and never a person. Throws a TypeError on
   * a bad type or id; the edge stores a touch of an undeclared type with the warning
   * `unknown_touch_type`. Resolves false (nothing queued) when this client may not send for the purpose.
   */
  async touch(
    type: string,
    id: string,
    input: TouchInput = {},
    who: Subject = {},
    opts?: Purpose | SendOptions,
  ): Promise<boolean> {
    const send: SendOptions = typeof opts === "string" ? { purpose: opts } : (opts ?? {});
    const attrs = touchAttrs(type, id, input) as E[keyof E & string];
    return this.track("touch" as keyof E & string, attrs, who, send);
  }

  /**
   * Moves a risk flag of a person (MK-102): `set` records an observed entry of `key`, `corroborate`
   * confirms the newest observed entry (`all: true`: every one), `clear` clears the key. The event
   * carries the purpose security (the edge keeps it for security only, so no consent receipt is
   * needed) and is sent from a server. A key is inert until corroborated unless the organization
   * says otherwise (`PUT /profiles/flag-keys`). Throws a TypeError on a bad key. Resolves false
   * (nothing queued) when this client may not send for the purpose.
   */
  async riskFlag(
    action: RiskFlagAction,
    key: string,
    who: Subject = {},
    input: RiskFlagInput = {},
    opts?: SendOptions,
  ): Promise<boolean> {
    const attrs = riskFlagAttrs(action, key, input) as E[keyof E & string];
    return this.track(RISK_FLAG_EVENTS[action] as keyof E & string, attrs, who, {
      purpose: "security",
      ...(opts ?? {}),
    });
  }

  /**
   * Relations between people (IN-78). `relations.set(subject, name, target)` records that `subject`
   * has the directed relation `name` to `target` (`referred_by`: the subject was referred by the
   * target); the first one written for a subject and name stays (`created: false` on a repeat). The
   * people are named like events name them (`person:<id>`, an account id), never by email address or
   * phone number. Server credentials only (a public key gets 403 server_only); it never merges the
   * two profiles and is erased with either person. Throws a TypeError on a bad name.
   * @since unreleased
   */
  get relations(): {
    set(
      subject: string,
      name: string,
      target: string,
      opts?: { source?: string; expiresAt?: string },
    ): Promise<{ created: boolean }>;
  } {
    return {
      set: (subject, name, target, opts = {}) => {
        if (!/^[a-z][a-z0-9_]{0,31}$/.test(name))
          throw new TypeError(
            "a relation name is a-z, 0-9 and _, starting with a letter (32 at most)",
          );
        if (!subject || !target) throw new TypeError("subject and target are required");
        return this.#c.send<{ created: boolean }>(
          "PUT",
          `/v1/profiles/${encodeURIComponent(subject)}/relations/${name}`,
          { target, ...opts },
        );
      },
    };
  }

  /**
   * Queues an event about a group and no person (EV-92): a store's stock count, a business account's
   * plan change. The group is the subject (`subject.groupId`), so no profile is built and the event
   * never counts as a person; server credentials only (a public key gets 403 group_subject_server_only).
   * The purposes are analytics (default) and security; any other is dropped by the edge with the
   * warning purpose_not_for_group_subject. Resolves false (nothing queued) when this client may not
   * send for the purpose.
   */
  async trackGroup(
    groupId: string,
    event: string,
    attributes: Props = {},
    options: SendOptions = {},
  ): Promise<boolean> {
    if (!groupId || groupId.length > 256) throw new RangeError("groupId is 1 to 256 characters");
    if (options.groupId && options.groupId !== groupId)
      throw new RangeError("groupId names the group already; leave it out of the options");
    const { groupId: _same, ...o } = options;
    if (!this.allowed(o.purpose)) return false;
    this.#check(event, attributes);
    if (this.#c.o.disabled) return true;
    const e = this.#prepare(this.#envelope(event, attributes, {}, o, [], groupId));
    if (e) this.#c.enqueue(e);
    return true;
  }

  /**
   * Sends consented events now, in one request; returns how many were sent. The edge judges each
   * event on its own; `atomic` makes it all or nothing (a 400, thrown, when any event is rejected).
   */
  async batch(
    events: {
      event: string;
      props?: Props;
      subject?: Subject;
      purpose?: Purpose | "inherit";
      options?: SendOptions;
    }[],
    opts: BatchOptions = {},
  ): Promise<number> {
    const items = events
      .filter((e) => this.allowed(e.purpose ?? e.options?.purpose))
      .map((e) => {
        this.#check(e.event, e.props ?? {});
        return this.#envelope(e.event, e.props ?? {}, e.subject ?? {}, {
          ...e.options,
          ...(e.purpose ? { purpose: e.purpose } : {}),
        });
      })
      .map((e) => this.#prepare(e))
      .filter((e): e is Envelope => !!e);
    await this.#c.configReady();
    const cfg = this.#c.config();
    const send = items
      .filter((e) => admits(cfg, e.eventName))
      .map((e) => (cfg?.redact?.length ? { ...e, attributes: redact(cfg, e.attributes) } : e));
    if (this.#c.o.disabled) return send.length;
    if (send.length)
      await this.#c.send(
        "POST",
        ROUTES.batch + atomicQuery(opts),
        { events: send, ...defaultsBody(opts) },
        uuid(),
      );
    return send.length;
  }

  async #direct(
    path: string,
    event: string,
    props: Props,
    who: Subject,
    o: TraitOptions,
    ids: Identifier[] = [],
  ): Promise<boolean | WaitedWrite> {
    if (!this.allowed(o.purpose)) return false;
    if (this.#c.o.disabled) return !o.wait;
    const e = this.#prepare(this.#envelope(event, props, who, o, ids));
    if (!o.wait) {
      if (e) await this.#c.send("POST", path, e, e.eventId);
      return true;
    }
    if (!e) return false;
    // sent now, not queued: the answer is the settled fate (EV-19)
    const w = o as WaitOptions;
    const r = await this.#c.send<Receipts>(
      "POST",
      path + eventWaitQuery(w),
      e,
      e.eventId,
      waitExtraMs(w),
    );
    return {
      fate: r.events[0]?.fate,
      reached: r.wait?.reached ?? false,
      waitedMs: r.wait?.waitedMs ?? 0,
      ...(r.wait?.skipped ? { skipped: r.wait.skipped } : {}),
      receipts: r,
    };
  }

  /** Links identifiers to a subject. Server-only: sends the normalised raw contact; the edge tokenises. */
  identify(
    who: Subject & { contact?: Contact; traits?: RegisteredTraits },
    opts: WaitOptions & TraitOps,
  ): Promise<WaitedWrite | false>;
  identify(
    who: Subject & { contact?: Contact; traits?: RegisteredTraits },
    opts?: Purpose | TraitOptions,
  ): Promise<boolean>;
  identify(
    who: Subject & { contact?: Contact; traits?: RegisteredTraits },
    opts?: Purpose | TraitOptions,
  ): Promise<boolean | WaitedWrite> {
    const { contact, traits, ...subject } = who;
    const ids = Object.entries(normalizeContact(contact ?? {})).map(([kind, value]) => ({
      kind,
      value,
    }));
    return this.#direct(
      ROUTES.identify,
      "identify",
      traits ?? {},
      subject,
      this.#opts(opts) as TraitOptions,
      ids,
    );
  }

  /**
   * Joins an anonymous id to an account at login (ID-2) via POST /v1/alias and says what happened.
   * Alias needs personalization consent: the local consent state is checked for it first (nothing
   * is sent and null comes back without it, or when the client is disabled), and the engine checks
   * the stored receipt (403 policy_denied). A 409 identity_conflict or identity_frozen is thrown
   * as an AliasConflictError whose `details` name the accounts, the profiles and the reason.
   * A purpose argument other than personalization still sets the local check; no need to pass one.
   * Audiences follow the merge within seconds: the folded profile gets an audience_exited with
   * reason "merged", the survivor an audience_entered with merged_from.
   */
  async alias(
    anonymousId: string,
    accountId: string,
    opts?: Purpose | SendOptions,
  ): Promise<AliasResult | null> {
    if (!this.allowed(this.#opts(opts).purpose ?? "personalization") || this.#c.o.disabled) {
      return null;
    }
    return this.#c.send<AliasResult>("POST", ROUTES.alias, { anonymousId, accountId }, uuid());
  }

  /**
   * Joins many anonymous ids to accounts (POST /v1/alias/batch), 1000 pairs per request: longer
   * lists are sent in chunks and the answers joined, `index` counting over the whole list. Each
   * pair is answered on its own, so a conflict in one never fails the others. Load the aliases
   * first, then import the history, so imported events land on the account profiles. With
   * `dryRun` nothing is changed and each row says what would happen. Needs personalization
   * consent like alias (null without it, nothing sent).
   */
  async aliasBatch(
    pairs: AliasPair[],
    opts: { dryRun?: boolean; purpose?: Purpose } = {},
  ): Promise<AliasBatchResult | null> {
    if (!this.allowed(opts.purpose ?? "personalization") || this.#c.o.disabled) return null;
    const out: AliasBatchResult = {
      results: [],
      counts: { merged: 0, linked: 0, noop: 0, denied: 0, conflict: 0, frozen: 0, invalid: 0 },
      dryRun: opts.dryRun ?? false,
    };
    for (let i = 0; i < pairs.length; i += 1000) {
      if (i > 0) await this.#c.pause();
      const r = await this.#c.send<AliasBatchResult>(
        "POST",
        ROUTES.aliasBatch,
        {
          pairs: pairs.slice(i, i + 1000).map((p) => ({
            anonymousId: p.anonymousId,
            accountId: p.accountId,
            ...(p.observedAt === undefined
              ? {}
              : {
                  observedAt:
                    p.observedAt instanceof Date ? p.observedAt.toISOString() : p.observedAt,
                }),
          })),
          ...(opts.dryRun ? { dryRun: true } : {}),
        },
        uuid(),
      );
      out.results.push(...r.results.map((x) => ({ ...x, index: x.index + i })));
      for (const k of Object.keys(out.counts) as AliasBatchRow["status"][])
        out.counts[k] += r.counts[k] ?? 0;
    }
    return out;
  }

  /**
   * Sets traits on a subject's profile. A `null` value removes the trait. The options may carry
   * the trait operators setOnce, inc, append, remove and unset (EV-74):
   * `traits({ accountId }, { plan: "pro" }, { inc: { listings_count: 1 }, unset: ["trial"] })`.
   * A trait is last-write-wins by `occurredAt` (or `seq` when you send one).
   */
  traits(
    who: Subject,
    traits: RegisteredTraits,
    opts: WaitOptions & TraitOps,
  ): Promise<WaitedWrite | false>;
  traits(who: Subject, traits: RegisteredTraits, opts?: Purpose | TraitOptions): Promise<boolean>;
  traits(
    who: Subject,
    traits: RegisteredTraits,
    opts?: Purpose | TraitOptions,
  ): Promise<boolean | WaitedWrite> {
    return this.#direct(ROUTES.traits, "traits", traits, who, this.#opts(opts) as TraitOptions);
  }

  /**
   * Writes traits for many subjects (POST /v1/traits/batch, EV-75; property secret or bearer only):
   * a nightly sync. Rows go in chunks of 1000, each with its own Idempotency-Key, so a retry of a
   * chunk never counts twice; the result adds up the counters of every chunk. Rows are stored like
   * imported events: not billed as live, profile_only unless `effects: "all"`. A trait written with
   * an older `occurredAt` never replaces a newer value. Each row takes the trait operators and
   * `scope` of `traits`: `traitsBatch([{ subject: { accountId }, traits: { plan: "pro" }, inc: { logins: 1 } }])`.
   */
  async traitsBatch(rows: TraitRow[], opts: TraitsBatchOptions = {}): Promise<ImportResult> {
    const total: ImportResult = {
      accepted: 0,
      quarantined: 0,
      duplicate: 0,
      test: 0,
      rejected: 0,
      valid: 0,
      anonymous: 0,
      sampled: 0,
      overBudget: 0,
      skipped: 0,
      errors: [],
      replayed: false,
      payloadMismatches: 0,
    };
    const purpose = opts.purpose ?? "analytics";
    if (!this.allowed(purpose)) return { ...total, skipped: rows.length };
    const body = rows.map(traitBatchRow); // a bad row fails before anything is sent
    if (this.#c.o.disabled) return { ...total, accepted: rows.length };
    let chunks = 0;
    let replayedChunks = 0;
    for (let i = 0; i < body.length; i += 1000) {
      if (i > 0) await this.#c.pause();
      const r = await this.#c.send<
        | (Partial<ReceiptCounters> & {
            replayed?: boolean;
            payloadMismatches?: number;
            events?: Receipt[];
          })
        | undefined
      >(
        "POST",
        ROUTES.traitsBatch + importQuery(opts),
        { purposes: [purposeWire(purpose)], traits: body.slice(i, i + 1000) },
        uuid(),
      );
      for (const k of COUNTERS) total[k] += r?.[k] ?? 0;
      for (const rc of r?.events ?? []) {
        if (IMPORT_OK.has(rc.status)) continue;
        total.errors.push({
          index: i + rc.index, // rows go out in order, so the chunk offset is the position in `rows`
          ...(rc.id ? { id: rc.id } : {}),
          status: rc.status,
          ...(rc.reason ? { reason: rc.reason } : {}),
          fields: rc.fields ?? [],
        });
      }
      total.payloadMismatches += r?.payloadMismatches ?? 0;
      chunks++;
      if (r?.replayed) replayedChunks++;
    }
    total.replayed = chunks > 0 && replayedChunks === chunks;
    return total;
  }

  /**
   * Associates a subject with a group (store, team) and sets the group's traits (POST /v1/group,
   * EV-11). The traits are stored on the group only because this is a server credential (a browser
   * key records the membership alone). `group_type` in the traits names the kind; a later call
   * without it keeps the kind; a null trait value removes the trait.
   */
  group(
    groupId: string,
    traits: Props | undefined,
    who: Subject | undefined,
    opts: WaitOptions,
  ): Promise<WaitedWrite | false>;
  group(
    groupId: string,
    traits?: Props,
    who?: Subject,
    opts?: Purpose | SendOptions,
  ): Promise<boolean>;
  group(
    groupId: string,
    traits: Props = {},
    who: Subject = {},
    opts?: Purpose | SendOptions,
  ): Promise<boolean | WaitedWrite> {
    return this.#direct(
      ROUTES.groupEvent,
      "group",
      { ...traits, group_id: groupId },
      who,
      this.#opts(opts),
    );
  }

  /** The last documents read, by request, with their etag: a repeat read is conditional and a 304 costs no lookup (PF-9). */
  readonly #docs = new Map<string, { etag: string; doc: Profile }>();

  /**
   * The profile document (PRO-1). An unknown subject is `{known:false}`, not an error. A repeat read of
   * the same request sends `If-None-Match` and returns the stored document on a 304 (the last 50 are kept;
   * `fresh: true` skips this). `afterEvent` (an event id) makes the read wait up to `waitMs` (default 500,
   * at most 2000) until that event is processed: read your own write (PF-7).
   */
  async profile(
    subject: string,
    opts: {
      purpose?: Purpose;
      include?: string[];
      keys?: string[];
      /** `"display"`: one sentence per value (`reasonText`) and no evidence, safe to show to the person (MK-98). */
      explain?: boolean | "display";
      /** With `explain: "display"`: the language of `reasonText` (BCP 47; en, es, fr, de, it, pt, nl, ja; default en). */
      locale?: string;
      /** With `explain: true`: also `reasonText` and `reasonKind` on each explained value, in this locale (PF-103). */
      explainLocale?: string;
      /** With the interests section: drop network interests whose newest signal is older than this bucket (PF-36). */
      networkRecency?: "7d" | "30d" | "90d";
      /**
       * Read one installed set of computed traits (MK-92), for example `"listing_priors"`: the
       * `computed` section and only the traits named `<set>_*`, a narrow read that costs one state row.
       * @since unreleased
       */
      set?: string;
      /**
       * With `explain: true` and `keys: ["interest.<node>"]`: a page of that interest's evidence. Pass
       * `explainMath.next` of the last page as `explainAfter`; `explainLimit` is 1..100 (default 20) (PF-101).
       */
      explainAfter?: string;
      explainLimit?: number;
      /** Edge deadline in ms (20..3000): past it the answer is `{known: false, fallback: "deadline"}`. */
      timeoutMs?: number;
      afterEvent?: string;
      waitMs?: number;
      fresh?: boolean;
    } & SectionOptions = {},
  ): Promise<Profile & ReadMeta> {
    if (this.#c.o.disabled) return { known: false };
    const purpose = opts.purpose ?? "personalization";
    const q = new URLSearchParams({ purpose: purposeName(purpose) ?? purpose });
    const sel = sectionSelection(opts.include, opts.keys);
    if (sel.include) q.set("include", sel.include);
    if (sel.keys) q.set("keys", sel.keys);
    if (opts.explain) q.set("explain", opts.explain === "display" ? "display" : "1");
    if (opts.locale) q.set("locale", opts.locale);
    if (opts.explainLocale) q.set("explainLocale", opts.explainLocale);
    if (opts.networkRecency) {
      if (!["7d", "30d", "90d"].includes(opts.networkRecency))
        throw new RangeError('profile: networkRecency is "7d", "30d" or "90d"');
      q.set("networkRecency", opts.networkRecency);
    }
    if (opts.set !== undefined) {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(opts.set))
        throw new RangeError("profile: set is a set name such as listing_priors");
      q.set("set", opts.set);
    }
    if (opts.explainAfter) q.set("explainAfter", opts.explainAfter);
    if (opts.explainLimit !== undefined) {
      if (!Number.isInteger(opts.explainLimit) || opts.explainLimit < 1 || opts.explainLimit > 100)
        throw new RangeError("profile: explainLimit is an integer 1..100");
      q.set("explainLimit", String(opts.explainLimit));
    }
    for (const [k, v] of sectionOptionParams(opts)) q.set(k, v);
    const path = ROUTES.profile.replace("{subject}", encodeURIComponent(subject)) + `?${q}`;
    // a wait for an event is never conditional: the point is to see what changed
    const key = opts.fresh || opts.afterEvent ? undefined : path;
    const kept = key ? this.#docs.get(key) : undefined;
    if (opts.afterEvent) q.set("afterEvent", opts.afterEvent);
    if (opts.afterEvent && opts.waitMs !== undefined) q.set("waitMs", String(opts.waitMs));
    const url = opts.afterEvent
      ? `${ROUTES.profile.replace("{subject}", encodeURIComponent(subject))}?${q}`
      : path;
    try {
      const res = await this.#c.readResponse(
        "GET",
        url,
        undefined,
        opts.timeoutMs,
        false,
        kept ? { ifNoneMatch: kept.etag } : undefined,
      );
      if (res.status === 304 && kept) return kept.doc;
      const out = withReadMeta((await res.json()) as Profile & { profile?: null }, res.headers);
      if (out.fallback === "deadline") {
        const { profile: _empty, ...meta } = out; // {profile: null} is the route's empty shape
        return { known: false, ...meta };
      }
      const etag = res.headers.get("etag") ?? (out as { etag?: string }).etag;
      if (key && etag) {
        this.#docs.delete(key);
        this.#docs.set(key, { etag, doc: out });
        if (this.#docs.size > 50) this.#docs.delete(this.#docs.keys().next().value as string);
      }
      return out;
    } catch (e) {
      if (e instanceof BivrothaError && e.status === 404) return { known: false };
      throw e;
    }
  }

  /** The last contexts read, by request, with their version: a repeat read is conditional and a 304 returns the stored one (MK-90). */
  readonly #contexts = new Map<string, { etag: string; ctx: ProfileContextRead }>();

  /**
   * The person's profile shaped for a model prompt (MK-90, MK-96): `summary` (a few plain sentences)
   * and `facts` (each marked `stated`, `inferred` or `observed`, with a confidence and a day), at most
   * `maxTokens` (64..4000, default 400) as estimated by bytes / 4. Never holds an identifier, a
   * sensitive category or a computed trait whose name does not start with `ctx_`. `purpose` is
   * `personalization` (default), `recommendations` or `security` (the `risk` block alone). For the
   * first two the person must have granted that purpose and `ai_assist`; without them the answer has
   * `access.allowed: false` and `access.missing`, no facts and is not an error. `topics` keeps only
   * those topics (sizes, brands, categories, budget, condition, interests, recent, lifecycle, computed,
   * risk). A repeat read sends `If-None-Match` with `version` and returns the stored context on a 304
   * (`fresh: true` skips this). Needs a secret key.
   */
  async profileContext(
    subject: string,
    opts: {
      purpose?: Purpose;
      maxTokens?: number;
      topics?: ProfileContextTopic[];
      locale?: string;
      format?: "both" | "text" | "json";
      fresh?: boolean;
    } = {},
  ): Promise<ProfileContextRead> {
    if (
      opts.maxTokens !== undefined &&
      (!Number.isInteger(opts.maxTokens) || opts.maxTokens < 64 || opts.maxTokens > 4000)
    )
      throw new RangeError("profileContext: maxTokens is an integer 64..4000");
    const bad = opts.topics?.find((t) => !PROFILE_CONTEXT_TOPICS.includes(t));
    if (bad) throw new RangeError(`profileContext: unknown topic ${bad}`);
    if (opts.topics && !opts.topics.length)
      throw new RangeError("profileContext: name at least one topic");
    if (opts.format && !["both", "text", "json"].includes(opts.format))
      throw new RangeError('profileContext: format is "both", "text" or "json"');
    const purpose = opts.purpose ?? "personalization";
    const q = new URLSearchParams({ purpose: purposeName(purpose) ?? purpose });
    if (opts.maxTokens !== undefined) q.set("maxTokens", String(opts.maxTokens));
    if (opts.topics) q.set("topics", opts.topics.join(","));
    if (opts.locale) q.set("locale", opts.locale);
    if (opts.format) q.set("format", opts.format);
    const path = `${ROUTES.profile.replace("{subject}", encodeURIComponent(subject))}/context?${q}`;
    const kept = opts.fresh ? undefined : this.#contexts.get(path);
    const res = await this.#c.readResponse(
      "GET",
      path,
      undefined,
      undefined,
      false,
      kept ? { ifNoneMatch: kept.etag } : undefined,
    );
    if (res.status === 304 && kept) return kept.ctx;
    const ctx = (await res.json()) as ProfileContextRead;
    const etag = res.headers.get("etag") ?? `W/"${ctx.version}"`;
    this.#contexts.delete(path);
    this.#contexts.set(path, { etag, ctx });
    if (this.#contexts.size > 50)
      this.#contexts.delete(this.#contexts.keys().next().value as string);
    return ctx;
  }

  /**
   * Why `key` has no value for the subject (PF-100). `key` is `<section>.<name>`: `interest.<node>`,
   * `segment.<id or name>`, `trait.<key>`, `prediction.<model>`, `computed.<name>` or
   * `preference.<key>`. Every reason that applies is listed, the primary first: consent, held_out,
   * disabled_aspect, quarantined, type_rejected, decayed, below_threshold, never_observed. A present
   * key answers `present: true` and no reasons. Needs a secret key: the answer names held events.
   */
  async whyNot(
    subject: string,
    key: string,
    opts: { purpose?: Purpose } = {},
  ): Promise<ProfileWhyNot> {
    if (typeof key !== "string" || !/^[a-z]+\.[^*]{1,252}$/.test(key))
      throw new RangeError("whyNot: key is <section>.<name> (interest.<node>, trait.<key>, ...)");
    const purpose = opts.purpose ?? "personalization";
    const q = new URLSearchParams({ key, purpose: purposeName(purpose) ?? purpose });
    return this.#c.send<ProfileWhyNot>(
      "GET",
      `${ROUTES.profileWhyNot.replace("{subject}", encodeURIComponent(subject))}?${q}`,
    );
  }

  /**
   * The aspects worth asking this person next, ranked by what the answer would add to the profile
   * (PF-119). Skips what is known or marked unknown by the person. `consent: "missing"` answers no
   * questions; pass `purposes` to ask before consent is stored. Write the answer with
   * `preferences.set(subject, { [key]: value })`: the aspect key is the preference key, one stated record (PF-71).
   */
  async nextQuestions(
    subject: string,
    opts: NextQuestionsOptions & { timeoutMs?: number } = {},
  ): Promise<NextQuestions & ReadMeta> {
    if (this.#c.o.disabled) return { subject, known: false, consent: "missing", questions: [] };
    const q = new URLSearchParams();
    for (const [k, v] of nextQuestionsParams(opts)) q.set(k, v);
    return this.#c.read<NextQuestions>(
      "GET",
      ROUTES.profileNextQuestions.replace("{subject}", encodeURIComponent(subject)) +
        (q.size ? `?${q}` : ""),
      undefined,
      opts.timeoutMs,
    );
  }

  /** Groups (GET /v1/groups), filtered by kind, trait or member; page with `cursor`. */
  readonly groups = {
    list: async (filter: GroupListFilter & { limit?: number; cursor?: string } = {}) => {
      const q = groupListQuery(filter);
      if (this.#c.o.disabled) return { groups: [] } as GroupListResult;
      return this.#c.send<GroupListResult>("GET", `/v1/groups?${q}`);
    },
    /**
     * Where a group stands among the groups of its kind (MK-15): its cohort, the cohort's quartiles
     * and its percentile. With `name` the answer is that one `GroupBenchmark`; without it `{groupId, benchmarks[]}` lists them all. `status` is ok,
     * cohort_too_small, no_value or opted_out. `day` (YYYY-MM-DD) picks a day; the latest by default.
     */
    benchmarks: (
      group: string,
      opts: { name?: string; day?: string } = {},
    ): Promise<GroupBenchmark | GroupBenchmarks> => {
      if (this.#c.o.disabled) return Promise.resolve({ groupId: group, benchmarks: [] });
      const q = new URLSearchParams();
      if (opts.name) q.set("name", opts.name);
      if (opts.day) q.set("day", opts.day);
      return this.#c.send<GroupBenchmark | GroupBenchmarks>(
        "GET",
        `/v1/groups/${encodeURIComponent(group)}/benchmarks${q.size ? `?${q}` : ""}`,
      );
    },
  };

  /**
   * Test profiles (PF-123, server credentials, development properties): a whole profile document for
   * a subject, answered by every read of it with `fixture: true`. `put` takes one `{subject, profile}`
   * or up to 100 as `fixtures`; a second put replaces the first. `get` with `subject` answers that
   * profile (404 `fixture_not_found`), without it a page. `delete` takes `{subject}` or `{all: true}`.
   * A production property answers 409 `fixtures_non_production`.
   */
  readonly fixtures = {
    put: (
      input: ProfileFixture | { fixtures: ProfileFixture[] },
    ): Promise<{ written: number; subjects: string[] }> =>
      this.#c.o.disabled
        ? Promise.resolve({ written: 0, subjects: [] })
        : this.#c.send("PUT", ROUTES.profileFixtures, input),
    get: (
      opts: { subject?: string; limit?: number; cursor?: string } = {},
    ): Promise<ProfileFixturePage | ProfileFixtureInfo> => {
      if (this.#c.o.disabled) return Promise.resolve({ fixtures: [], nextCursor: null });
      const q = new URLSearchParams();
      if (opts.subject) q.set("subject", opts.subject);
      if (opts.limit) q.set("limit", String(opts.limit));
      if (opts.cursor) q.set("cursor", opts.cursor);
      return this.#c.send("GET", `${ROUTES.profileFixtures}${q.size ? `?${q}` : ""}`);
    },
    delete: (opts: { subject: string } | { all: true }): Promise<{ deleted: number }> => {
      if (this.#c.o.disabled) return Promise.resolve({ deleted: 0 });
      const q = new URLSearchParams("subject" in opts ? { subject: opts.subject } : { all: "1" });
      return this.#c.send("DELETE", `${ROUTES.profileFixtures}?${q}`);
    },
  };

  features(
    subject: string,
    patterns: string[],
    opts: {
      purpose: Purpose;
      country?: string;
      subdivision?: string;
      /** Edge deadline in ms (20..3000): past it the answer is `{features: [], fallback: "deadline"}`. */
      timeoutMs?: number;
    },
  ): Promise<Record<string, unknown> & ReadMeta> {
    if (this.#c.o.disabled) return Promise.resolve({});
    const q = new URLSearchParams({
      keys: patterns.join(","),
      purpose: purposeName(opts.purpose) ?? opts.purpose,
    });
    // where the person is, for the region's consent default (CS-3)
    if (opts.country) q.set("country", opts.country);
    if (opts.country && opts.subdivision) q.set("subdivision", opts.subdivision);
    return this.#c.read<Record<string, unknown>>(
      "GET",
      ROUTES.profileFeatures.replace("{subject}", encodeURIComponent(subject)) + `?${q}`,
      undefined,
      opts.timeoutMs,
    );
  }

  readonly preferences = {
    /**
     * The stored preferences. `keys` reads only those entries (1..50), each a name or an aspect key
     * such as `commerce.favorite_brands`: the short name and the aspect key of one fact answer the
     * same entry, which carries its `aspect` (PF-71).
     */
    get: async (subject: string, o: { keys?: string[] } = {}): Promise<Preferences> => {
      const keys = o.keys === undefined ? undefined : preferenceKeysParam(o.keys);
      return this.#c.o.disabled
        ? { subject, preferences: {} }
        : this.#c.send(
            "GET",
            ROUTES.profilePreferences.replace("{subject}", encodeURIComponent(subject)) +
              (keys ? `?keys=${encodeURIComponent(keys)}` : ""),
          );
    },
    /**
     * Stated preferences by default; inference never overwrites them (PREF-1). A server may record
     * what a model inferred or the network supplied with `source`, `confidence` and `actor` (who
     * or what set them; kept in the history, PREF-5). Needs the personalization purpose.
     *
     * Price ranges: `price_band` is one {@link PriceBand} for everything, `price_bands` a
     * {@link CategoryPriceBand} per category (at most 100, one per category; a second band for the
     * same category is a 422). Recommendations use them when a slot or request sets the rule
     * `price_bands: {mode: "lift" | "filter"}`; `price_bands` falls back to `price_band` for a
     * category without a band.
     */
    set: async (
      subject: string,
      values: Record<string, unknown>,
      opts: PreferenceSource = {},
    ): Promise<boolean> => {
      if (!this.allowed("personalization")) return false;
      if (this.#c.o.disabled) return true;
      const q = opts.actor ? `?actor=${encodeURIComponent(opts.actor)}` : "";
      await this.#c.send(
        "PUT",
        ROUTES.profilePreferences.replace("{subject}", encodeURIComponent(subject)) + q,
        {
          values,
          source: opts.source,
          confidence: opts.confidence,
          setAt: opts.setAt instanceof Date ? opts.setAt.toISOString() : opts.setAt,
        },
        uuid(),
      );
      return true;
    },
    /**
     * Like `set`, and answers what the edge said: `warnings` lists entries of `not_interested` or
     * `category` that look like a node but are not one (nothing is rejected). `ok` is false when
     * the personalization purpose is not granted and nothing was sent.
     */
    put: async (
      subject: string,
      values: Record<string, unknown>,
      opts: PreferenceSource = {},
    ): Promise<{ ok: boolean; warnings: PreferenceWarning[] }> => {
      if (!this.allowed("personalization")) return { ok: false, warnings: [] };
      if (this.#c.o.disabled) return { ok: true, warnings: [] };
      const q = opts.actor ? `?actor=${encodeURIComponent(opts.actor)}` : "";
      const out = await this.#c.send<{ warnings?: PreferenceWarning[] }>(
        "PUT",
        ROUTES.profilePreferences.replace("{subject}", encodeURIComponent(subject)) + q,
        { values, source: opts.source, confidence: opts.confidence },
        uuid(),
      );
      return { ok: true, warnings: out?.warnings ?? [] };
    },
    /**
     * Clears the subject's stored preferences: stated values by default, or `source` (`inferred`,
     * `network`, `all`, a list such as `"inferred,network"`). The default leaves inferred and
     * network values in place. Interests and the read-time inferred category are never touched.
     * `aspect: "<key>"` removes one entry of the `aspects` preference, back to "let the data decide" (PF-122).
     */
    clear: (
      subject: string,
      opts: { source?: PreferenceClearSource; aspect?: string } = {},
    ): Promise<PreferencesCleared> =>
      this.#c.send(
        "DELETE",
        ROUTES.profilePreferences.replace("{subject}", encodeURIComponent(subject)) +
          (opts.aspect
            ? `?aspect=${encodeURIComponent(opts.aspect)}`
            : opts.source
              ? `?source=${encodeURIComponent(opts.source)}`
              : ""),
      ),
    /**
     * Adds entries to a list preference without sending the whole list (PF-73). An entry is a
     * value or `{value, weight?, expiresAt?, addedAt?, note?}`; `ttlDays` is how long a
     * `hidden_items` entry without `expiresAt` lasts (default 90). A list past its cap loses its
     * oldest entries, and `warnings` says so (`code: "truncated"`). Needs the personalization purpose
     * (`ok: false` and nothing sent without it).
     */
    add: (
      subject: string,
      key: string,
      entries: PreferenceEntry | PreferenceEntry[],
      opts: { ttlDays?: number; actor?: string } = {},
    ): Promise<
      { warnings?: Array<PreferenceWarning | TruncatedWarning> } & Record<string, unknown>
    > =>
      !this.allowed("personalization")
        ? Promise.resolve({ ok: false })
        : this.#c.o.disabled
          ? Promise.resolve({})
          : this.#c.send(
              "PATCH",
              ROUTES.profilePreferences.replace("{subject}", encodeURIComponent(subject)) +
                (opts.actor ? `?actor=${encodeURIComponent(opts.actor)}` : ""),
              {
                add: {
                  [key]: (Array.isArray(entries) ? entries : [entries]).map((e) =>
                    typeof e === "string"
                      ? e
                      : {
                          ...e,
                          ...(e.expiresAt instanceof Date
                            ? { expiresAt: e.expiresAt.toISOString() }
                            : {}),
                          ...(e.addedAt instanceof Date
                            ? { addedAt: e.addedAt.toISOString() }
                            : {}),
                        },
                  ),
                },
                ...(opts.ttlDays ? { ttlDays: opts.ttlDays } : {}),
              },
              uuid(),
            ),
    /** Removes values from a list preference. Needs the personalization purpose (`ok: false` without it). */
    remove: (
      subject: string,
      key: string,
      values: string | string[],
      opts: { actor?: string } = {},
    ): Promise<Record<string, unknown>> =>
      !this.allowed("personalization")
        ? Promise.resolve({ ok: false })
        : this.#c.o.disabled
          ? Promise.resolve({})
          : this.#c.send(
              "PATCH",
              ROUTES.profilePreferences.replace("{subject}", encodeURIComponent(subject)) +
                (opts.actor ? `?actor=${encodeURIComponent(opts.actor)}` : ""),
              { remove: { [key]: Array.isArray(values) ? values : [values] } },
              uuid(),
            ),
    /** A page of the subject's hide list (`hidden_items`), newest first. */
    hiddenItems: (
      subject: string,
      opts: { cursor?: string; limit?: number } = {},
    ): Promise<HiddenItemsPage> => {
      if (this.#c.o.disabled) return Promise.resolve({ count: 0, items: [], nextCursor: null });
      const q = new URLSearchParams();
      if (opts.cursor) q.set("cursor", opts.cursor);
      if (opts.limit) q.set("limit", String(opts.limit));
      const qs = q.size ? `?${q}` : "";
      return this.#c.send(
        "GET",
        `${ROUTES.profilePreferences.replace("{subject}", encodeURIComponent(subject))}/hidden-items${qs}`,
      );
    },
    history: (subject: string, limit = 100): Promise<{ subject: string; history: unknown[] }> =>
      this.#c.send(
        "GET",
        ROUTES.preferenceHistory.replace("{subject}", encodeURIComponent(subject)) +
          `?limit=${limit}`,
      ),
  };

  /**
   * Whether email, SMS or push may still be used to message a person (IN-21, server only). `set`
   * stores the state on every id of the person; messaging destinations skip a channel that is not
   * `subscribed` (delivery reason `channel_unsubscribed` or `channel_bounced`), and every other
   * destination still gets the event. No grant is needed: stopping messages is always allowed.
   */
  readonly subscriptions = {
    set: (
      subject: string,
      channel: "email" | "sms" | "push",
      state: "subscribed" | "unsubscribed" | "bounced",
      opts: { reason?: string } = {},
    ): Promise<{ subject: string; channel: string; state: string; updatedAt: string } | null> =>
      this.#c.o.disabled
        ? Promise.resolve(null)
        : this.#c.send("POST", SUBSCRIPTIONS_ROUTE, {
            subject,
            channel,
            state,
            ...(opts.reason ? { reason: opts.reason } : {}),
          }),
  };

  /**
   * First-party handoff (MK-80): a token that carries a person's anonymous id on one of your
   * properties to another property of your organisation, so a link in an email or a message can join
   * the two ids when it is opened. `issue(subject, audienceProperty, ttlSeconds)`: `subject` is the
   * anonymous id on this property, `audienceProperty` the property id the link opens, `ttlSeconds`
   * 60 to 2592000 (default 60). Put `token` on the link as the query parameter `bv_h`; the
   * destination's SDK redeems it. It needs no TCF purposes; the destination joins the ids only when
   * the person has agreed to personalization there. A property of another organisation rejects
   * with a 403 BivrothaError (`not_same_org`). Resolves null when the SDK is disabled.
   */
  readonly handoff = {
    issue: (
      subject: string,
      audienceProperty: string,
      ttlSeconds?: number,
    ): Promise<{ token: string; expiresAt: string } | null> =>
      this.#c.o.disabled
        ? Promise.resolve(null)
        : this.#c
            .send<{ token: string; expires_at: string }>("POST", ROUTES.handoffIssue, {
              kind: "first_party",
              subject,
              audienceProperty,
              ...(ttlSeconds ? { ttlSeconds } : {}),
            })
            .then((r) => ({ token: r.token, expiresAt: r.expires_at })),
  };

  /**
   * Embed tokens (MK-83): recommendations on a page of a site you do not own, with nothing stored
   * about the visitor. `mint({origin, group, slots, ttlSeconds})` answers a token that works only
   * from that https origin, only for `recommend` and the event calls, only for the listed slots, and
   * shows only the items of the owner `group`. Give `token` to the page (the browser SDK's
   * `@bivrotha/sdk/embed` or `<bv-recommended embed-token>`); it is shown once, so do not log it.
   * `ttlSeconds` is 60 to 2592000 (default 86400). Resolves null when the SDK is disabled.
   */
  readonly embedTokens = {
    mint: (o: {
      origin: string;
      group: string;
      slots: string[];
      ttlSeconds?: number;
    }): Promise<{
      token: string;
      header: string;
      origin: string;
      group: string;
      slots: string[];
      expiresAt: string;
    } | null> =>
      this.#c.o.disabled
        ? Promise.resolve(null)
        : this.#c.send("POST", "/v1/embed-tokens", o, uuid()),
  };

  /**
   * A subject's emails and phone numbers, masked (server only). `list` answers the contacts your
   * own events sent; `remove` takes one off the subject by the id `list` returned and rejects with
   * a 404 BivrothaError when it is not the subject's. To swap one for another send `replaces`
   * with an identify.
   */
  readonly contacts = {
    list: (
      subject: string,
    ): Promise<{ subject: string; profileId: string; contacts: ProfileContact[] }> =>
      this.#c.o.disabled
        ? Promise.resolve({ subject, profileId: "", contacts: [] })
        : this.#c.send(
            "GET",
            ROUTES.profileContacts.replace("{subject}", encodeURIComponent(subject)),
          ),
    remove: (subject: string, id: string): Promise<{ removed: boolean }> =>
      this.#c.o.disabled
        ? Promise.resolve({ removed: false })
        : this.#c.send(
            "DELETE",
            ROUTES.profileContact
              .replace("{subject}", encodeURIComponent(subject))
              .replace("{id}", encodeURIComponent(id)),
          ),
  };

  /**
   * A person's wearers (PF-20): named sub-profiles with their own sizes, each with a `confidence`
   * that decays with `halfLifeDays`. `set` changes one wearer without rewriting the others. Events
   * carrying `context.wearer` with the id build that wearer's sizes, never the person's own.
   */
  readonly wearers = {
    list: (subject: string): Promise<{ subject: string; wearers: Wearer[] }> =>
      this.#c.o.disabled
        ? Promise.resolve({ subject, wearers: [] })
        : this.#c.send(
            "GET",
            ROUTES.profileWearers.replace("{subject}", encodeURIComponent(subject)),
          ),
    set: (
      subject: string,
      id: string,
      wearer: WearerInput,
    ): Promise<{ subject: string; wearer: Wearer; changed: boolean; wearers: Wearer[] }> =>
      this.#c.o.disabled
        ? Promise.resolve({ subject, wearer: { id, ...wearer }, changed: false, wearers: [] })
        : this.#c.send(
            "PUT",
            ROUTES.profileWearer
              .replace("{subject}", encodeURIComponent(subject))
              .replace("{wearer}", encodeURIComponent(id)),
            wearer,
            uuid(),
          ),
    remove: (
      subject: string,
      id: string,
    ): Promise<{ subject: string; wearer: string; removed: boolean; wearers: Wearer[] }> =>
      this.#c.o.disabled
        ? Promise.resolve({ subject, wearer: id, removed: false, wearers: [] })
        : this.#c.send(
            "DELETE",
            ROUTES.profileWearer
              .replace("{subject}", encodeURIComponent(subject))
              .replace("{wearer}", encodeURIComponent(id)),
          ),
  };

  /**
   * Any number of subjects, sent in batches of 1,000 when `include` names only segments, predictions,
   * computed, preferences and consent and `explain` is off, otherwise 100 (25 with `explain`, PF-113).
   * A failing subject carries its own `error`; the answer keeps the order of `subjects`.
   */
  async profiles(subjects: string[], opts: ProfileOptions = {}): Promise<LookupResult["profiles"]> {
    const narrow =
      !opts.explain && !!opts.include?.length && opts.include.every((n) => NARROW_SECTIONS.has(n));
    const size = opts.explain ? 25 : narrow ? 1000 : 100;
    const out: LookupResult["profiles"] = [];
    for (let i = 0; i < subjects.length; i += size)
      out.push(...(await this.lookup(subjects.slice(i, i + size), opts)).profiles);
    return out;
  }

  /**
   * Up to 100 subjects in one call (1,000 for the cheap sections, see `profiles`); a failing subject
   * carries its own `error`. `timeoutMs` (20..3000): past it `profiles` is empty and `fallback` is "deadline".
   */
  lookup(
    subjects: string[],
    opts: ProfileOptions & { timeoutMs?: number } = {},
  ): Promise<LookupResult & ReadMeta> {
    const { include, keys, timeoutMs, ...rest } = opts;
    sectionOptionParams(opts); // the same range checks, before the call
    return this.#c.read(
      "POST",
      ROUTES.profileLookup,
      {
        subjects,
        ...rest,
        ...(include ? { include: include.join(",") } : {}),
        ...(keys ? { keys: keys.join(",") } : {}),
      },
      timeoutMs,
    );
  }

  /**
   * Account or group profile (a store, team or company): traits merge, `members` replaces the
   * list, `addMembers` / `removeMembers` change it (no member cap). A trait named after an aspect
   * that can describe a group (`marketplace_seller.shop_status`) is checked against the aspect
   * (422 `invalid_traits`, `aspect_disabled`, `aspect_not_for_groups`) and stored under its
   * canonical key; `warnings` names a trait that was stored as a free-form trait or changed to fit.
   */
  setGroup(
    groupId: string,
    body: {
      kind?: string;
      /** The group this one sits under (EV-93), or null to remove it; leave out to keep it. */
      parent?: string | null;
      traits?: Props;
      members?: GroupMember[];
      addMembers?: GroupMember[];
      removeMembers?: GroupMember[];
      /** A trait is not written when its stored `observedAt` is newer (EV-94); default now. */
      observedAt?: string;
      /** Who wrote the traits (1 to 64 characters), kept in the trait history; default `api`. */
      source?: string;
    },
  ): Promise<{
    groupId: string;
    ok: boolean;
    warnings?: GroupWriteWarning[];
    /** Traits not written because the stored value is newer than `observedAt`. */
    skipped?: string[];
  }> {
    return this.#c.send("PUT", ROUTES.group.replace("{group}", encodeURIComponent(groupId)), body);
  }

  /**
   * Writes up to 1,000 groups (20,000 member entries in all) in one call (EV-94). Each group is the
   * body of `setGroup` plus `groupId`, is written on its own, and has its own entry in `results`
   * (`status` `ok` or `error`); one bad group never fails the others. A trait set to null is removed.
   * Server credentials only.
   */
  setGroups(
    groups: ({ groupId: string } & Parameters<Bivrotha["setGroup"]>[1])[],
  ): Promise<GroupsBatchResult> {
    return this.#c.send("POST", "/v1/groups/batch", { groups }, undefined, 30000);
  }

  /**
   * Renames a group id (EV-94), keeping its traits, members and history. The old id still reads the
   * group (with `rekeyedFrom`). `merge: true` merges into a group that already has the new id;
   * without it that is a 409 `group_exists`. Server credentials only.
   */
  rekeyGroup(
    from: string,
    to: string,
    opts: { merge?: boolean } = {},
  ): Promise<{ from: string; to: string; members: number; merged: boolean }> {
    return this.#c.send("POST", "/v1/groups/rekey", { from, to, ...opts });
  }

  /** What was written to a group's traits, newest first (EV-94); page with `cursor`. Server credentials only. */
  groupTraitHistory(
    groupId: string,
    opts: { key?: string; limit?: number; cursor?: string } = {},
  ): Promise<GroupTraitHistory> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) if (v !== undefined) q.set(k, String(v));
    const qs = q.toString() ? `?${q}` : "";
    return this.#c.send("GET", `/v1/groups/${encodeURIComponent(groupId)}/traits/history${qs}`);
  }

  /**
   * Group rolled up from members' consent-gated documents for `purpose` (default analytics).
   * `profile` is the group's own profile (computed traits of its kind, audiences of groups,
   * predictions, interests), null while nothing has been attributed to it.
   *
   * The read is bounded however many members the group has. `include` picks the sections
   * (`["traits"]` reads the group row and `memberCount` and nothing else); members are one page
   * (`limit`, `cursor`, `sort`, `search`, then `nextCursor`). The roll-up is kept for 15 minutes:
   * `rollupStatus` says `fresh`, `stale` (a refresh is queued) or `pending` (a first roll-up of a
   * large group is being computed, `rollup` absent) and `rollupAsOf` when it was read.
   * `rollup: "wait"` computes it inside the call (up to 2,000 members, 3 seconds).
   */
  getGroup(
    groupId: string,
    opts: {
      purpose?: string;
      after?: string;
      limit?: number;
      cursor?: string;
      sort?: string;
      search?: string;
      include?: GroupSection[];
      /**
       * `wait` computes the roll-up inside the call (PF-26); `descendants` also rolls up the members
       * of every group below this one (EV-93; read live, never stored); `self` is the default. Both
       * together are `"descendants,wait"`.
       */
      rollup?: "wait" | "self" | "descendants" | "descendants,wait";
    } = {},
  ): Promise<GroupRead> {
    const q = new URLSearchParams();
    if (opts.purpose) q.set("purpose", opts.purpose);
    if (opts.after) q.set("after", opts.after);
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.cursor) q.set("cursor", opts.cursor);
    if (opts.sort) q.set("sort", opts.sort);
    if (opts.search) q.set("search", opts.search);
    if (opts.include?.length) q.set("include", opts.include.join(","));
    if (opts.rollup) q.set("rollup", opts.rollup);
    const qs = q.toString() ? `?${q}` : "";
    return this.#c.send<GroupRead>(
      "GET",
      ROUTES.group.replace("{group}", encodeURIComponent(groupId)) + qs,
      undefined,
      undefined,
      // rollup=wait lets the engine compute for 3 s on top of the usual read
      opts.rollup?.split(",").includes("wait") ? 3000 : 0,
    );
  }

  /**
   * Groups proposed from people who share a postal address or a payment fingerprint (households),
   * oldest first; page with `cursor`. Off until the organization turns group proposals on. A
   * proposal names its members and what they share, never the shared value.
   */
  listGroupProposals(
    opts: {
      kind?: string;
      status?: GroupProposalStatus | "all";
      limit?: number;
      cursor?: string;
    } = {},
  ): Promise<GroupProposalList> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) if (v !== undefined) q.set(k, String(v));
    const qs = q.toString() ? `?${q}` : "";
    return this.#c.send("GET", `/v1/groups/proposals${qs}`);
  }

  /**
   * Accepts a proposal (an ordinary group of its kind is made; `groupId` names it, else
   * `<kind>:<12 characters of the id>`) or dismisses it (the same people at the same value are not
   * proposed again). Deciding twice the same way is answered again; the other way is a 409.
   */
  decideGroupProposal(
    id: string,
    action: "accept" | "dismiss",
    opts: { groupId?: string; actor?: string } = {},
  ): Promise<{ id: string; status: "accepted" | "dismissed"; groupId: string | null }> {
    const q = opts.actor ? `?actor=${encodeURIComponent(opts.actor)}` : "";
    const body = opts.groupId === undefined ? { action } : { action, groupId: opts.groupId };
    return this.#c.send("POST", `/v1/groups/proposals/${encodeURIComponent(id)}${q}`, body);
  }

  /**
   * Profile changes after `after` (audience entered, interest crossed, score moved, ...).
   * `names: "legacy"` returns the deprecated `segment_entered` / `segment_exited` kinds.
   * `kinds` keeps only those kinds, such as `["consent_changed"]` (a person's consent changes) or
   * `["state_changed", "computed_crossed"]`; a name that is no change kind throws a 400 naming `kinds`.
   * The feed keeps 7 days: an `after` older than that throws a {@link CursorExpiredError} (410
   * `cursor_expired`) whose `resyncFrom.after` is where to continue once the state is read again.
   * `oldestAvailable` in the answer is the oldest row still kept.
   */
  changes(
    opts: {
      after?: string;
      subject?: string;
      limit?: number;
      names?: "current" | "legacy";
      kinds?: string[];
    } = {},
  ): Promise<{
    changes: ProfileChange[];
    next: string;
    oldestAvailable?: { id: number; at: string } | null;
  }> {
    const q = new URLSearchParams();
    if (opts.names) q.set("names", opts.names);
    if (opts.kinds?.length) q.set("kinds", opts.kinds.join(","));
    if (opts.after) q.set("after", opts.after);
    if (opts.subject) q.set("subject", opts.subject);
    if (opts.limit) q.set("limit", String(opts.limit));
    return this.#c.send("GET", `${ROUTES.profileChanges}?${q}`);
  }

  /**
   * Follows GET /v1/profiles/changes/stream (server-sent events). The server closes the stream
   * every 10 minutes; this reconnects from the last change id (the edge reads `after` like
   * Last-Event-ID) with jittered backoff, until `signal` aborts. Auth errors (4xx) throw.
   * `names: "legacy"` returns the deprecated `segment_entered` / `segment_exited` kinds.
   * `kinds` streams only those kinds, such as `["consent_changed"]`.
   *
   * A cursor older than the 7 days the feed keeps ends the stream with a `cursor_expired` event. By
   * default that throws a {@link CursorExpiredError}; read the state of the people you follow again and
   * start over from `error.resyncFrom.after`. With `onExpired: "resync"` the stream continues from
   * `resyncFrom.after` by itself and yields one {@link ChangeGap} where the lost changes were.
   */
  changeStream(opts?: ChangeStreamParams & { onExpired?: "throw" }): AsyncGenerator<ProfileChange>;
  changeStream(
    opts: ChangeStreamParams & { onExpired: "resync" },
  ): AsyncGenerator<ProfileChange | ChangeGap>;
  async *changeStream(
    opts: ChangeStreamParams & { onExpired?: "throw" | "resync" } = {},
  ): AsyncGenerator<ProfileChange | ChangeGap> {
    if (this.#c.o.disabled) return;
    const sleep = this.#c.o.sleep ?? defaultSleep;
    const dec = new TextDecoder();
    let after = opts.after;
    let backoff = 1000;
    while (!opts.signal?.aborted) {
      const q = new URLSearchParams();
      if (after) q.set("after", after);
      if (opts.subject) q.set("subject", opts.subject);
      if (opts.names) q.set("names", opts.names);
      if (opts.kinds?.length) q.set("kinds", opts.kinds.join(","));
      try {
        const res = await this.#c.raw(
          "GET",
          `${ROUTES.profileChangesStream}?${q}`,
          undefined,
          undefined,
          opts.signal,
          true,
        );
        if (!res.body) throw new BivrothaError(0, "change stream: empty body", "network_error");
        const p = new SSEParser();
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const ev of p.push(dec.decode(value, { stream: true }))) {
            if (ev.event === "cursor_expired") {
              const body = parseJsonObject(ev.data) as {
                message?: string;
                resyncFrom?: unknown;
                retentionDays?: unknown;
              };
              const err = new CursorExpiredError(
                410,
                body.message ?? "cursor_expired",
                "cursor_expired",
                [],
                undefined,
                undefined,
                undefined,
                false,
                body.resyncFrom,
                body.retentionDays,
              );
              if (opts.onExpired !== "resync") {
                await reader.cancel().catch(() => {});
                throw err;
              }
              const gap: ChangeGap = {
                kind: "gap",
                from: after ?? "0",
                to: err.resyncFrom.after,
                at: err.resyncFrom.at,
              };
              after = err.resyncFrom.after;
              yield gap;
              continue;
            }
            if (ev.event !== "change") continue;
            const ch = JSON.parse(ev.data) as ProfileChange;
            after = ev.id || String(ch.id);
            yield ch;
          }
          backoff = 1000;
        }
      } catch (e) {
        if (opts.signal?.aborted) return;
        if (e instanceof BivrothaError && e.status >= 400 && e.status < 500 && e.status !== 429)
          throw e;
        this.#c.report(e, { op: "changeStream" });
      }
      if (opts.signal?.aborted) return;
      await sleep(backoff / 2 + Math.random() * backoff);
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  /**
   * Imports historical events with their real timestamps (POST /v1/import; property secret or
   * bearer only). Up to 395 days back, 1000 events per request, own rate limit, not billed as live,
   * no sampling or budgets. A row keeps its eventId when it has one; a row without one gets an id
   * derived from its event name, occurredAt, subject and props (see importEventId), so running the
   * same file again sends the same ids and every row comes back `duplicate` (`replayed: true`) for as
   * long as the edge remembers ids (dedupe.windowSeconds in GET /v1/limits).
   * Sent in chunks of 1000; the result adds up the counters of every chunk. `atomic` is all or
   * nothing per chunk. Imported events are profile_only by default: nothing is sent for them
   * (`effects: "all"` opts the run in; an event's own `effects` wins).
   *
   * One bad row does not stop the others: the result lists every row that was not accepted in
   * `errors` (with the row's index in `events`), and `rejected` counts them. `dryRun: true` checks
   * the rows and stores nothing. `importId` stamps the run on its events; without one the first
   * request opens a run and the result's `importId` names it (later chunks join it). A body over 64 KiB is
   * gzipped (`gzip` overrides).
   */
  async importEvents(
    events: {
      event: string;
      occurredAt: string | Date;
      props?: Props;
      subject?: Subject;
      purpose?: Purpose | "inherit";
      eventId?: string;
      /** This event's own effects; wins over opts.effects. */
      effects?: Effects;
      detection?: Detection;
      /** Who caused the event; default the client's `actor`, else a person. */
      actor?: Actor;
    }[],
    opts: BatchOptions = {},
  ): Promise<ImportResult> {
    const total: ImportResult = {
      accepted: 0,
      quarantined: 0,
      duplicate: 0,
      test: 0,
      rejected: 0,
      valid: 0,
      anonymous: 0,
      sampled: 0,
      overBudget: 0,
      skipped: 0,
      errors: [],
      replayed: false,
      payloadMismatches: 0,
    };
    if (opts.dryRun) total.dryRun = true;
    let chunks = 0;
    let replayedChunks = 0;
    // the events bucket as the last answer left it: tokens left and refill per second (EV-99)
    let pace: ImportPace | undefined;
    // each row the consent filter keeps, with its position in `events` (what errors[].index names)
    const items: { e: (typeof events)[number]; at: number }[] = [];
    events.forEach((e, at) => {
      if (this.allowed(e.purpose)) items.push({ e, at });
    });
    total.skipped = events.length - items.length;
    if (this.#c.o.disabled) return { ...total, accepted: items.length };
    for (let i = 0; i < items.length; i += 1000) {
      if (i > 0) await this.#c.pause();
      const at: number[] = []; // events[] position of each envelope of this chunk
      const chunk: Envelope[] = [];
      for (const { e, at: pos } of items.slice(i, i + 1000)) {
        const env = this.#prepare(
          this.#envelope(e.event, e.props ?? {}, e.subject ?? {}, {
            eventId: e.eventId ?? importEventId(e),
            ...(e.purpose ? { purpose: e.purpose } : {}),
            ...(e.effects ? { effects: e.effects } : {}),
            ...(e.detection ? { detection: e.detection } : {}),
            ...(e.actor ? { actor: e.actor } : {}),
            occurredAt: new Date(e.occurredAt),
          }),
        );
        if (!env) continue;
        chunk.push(env);
        at.push(pos);
      }
      // wait until the bucket holds this chunk instead of being refused for it
      if (pace && pace.rate > 0 && pace.remaining < chunk.length)
        await (this.#c.o.sleep ?? defaultSleep)(
          Math.ceil((chunk.length - pace.remaining) / pace.rate) * 1000,
        );
      const sent = await this.#sendImportChunk(chunk, opts);
      pace = sent.pace;
      const r = sent.body;
      for (const k of COUNTERS) total[k] += r?.[k] ?? 0;
      for (const rc of r?.events ?? []) {
        if (IMPORT_OK.has(rc.status)) continue;
        total.errors.push({
          index: at[rc.index] ?? rc.index,
          ...(rc.id ? { id: rc.id } : {}),
          status: rc.status,
          ...(rc.reason ? { reason: rc.reason } : {}),
          fields: rc.fields ?? [],
        });
      }
      total.payloadMismatches += r?.payloadMismatches ?? 0;
      // the first chunk opens the run when no importId was given; the others join it (EV-97)
      if (r?.importId && !opts.dryRun) {
        total.importId = r.importId;
        opts = { ...opts, importId: r.importId };
      }
      chunks++;
      if (r?.replayed) replayedChunks++;
    }
    total.replayed = chunks > 0 && replayedChunks === chunks;
    return total;
  }

  /**
   * One import request. A 429 (`rate_limited`, scope `import_events` or `import_backlog`) is waited
   * out for its Retry-After and the same chunk is sent again with the same event ids and the same
   * idempotency key, up to IMPORT_RETRIES times, then the error is thrown.
   */
  async #sendImportChunk(
    chunk: Envelope[],
    opts: BatchOptions,
  ): Promise<{ body: ImportChunkAnswer | undefined; pace: ImportPace | undefined }> {
    const key = uuid();
    const body = {
      events: chunk,
      ...defaultsBody(opts),
      ...(opts.gzip === undefined ? {} : { [GZIP]: opts.gzip }),
    };
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.#c.raw("POST", ROUTES.bulkImport + importQuery(opts), body, key);
        const text = await res.text();
        return {
          body: (text ? JSON.parse(text) : undefined) as ImportChunkAnswer | undefined,
          pace: importPace(res.headers),
        };
      } catch (e) {
        if (!(e instanceof RateLimitError) || attempt >= IMPORT_RETRIES) throw e;
        const secs = e.retryAfter ?? Math.ceil((e.retryAfterMs ?? 0) / 1000);
        await (this.#c.o.sleep ?? defaultSleep)(Math.max(1, secs) * 1000);
      }
    }
  }

  /**
   * One bulk consent request. A 429 (the import limiter) is waited out for its Retry-After and the
   * same request is sent again with the same idempotency key, up to CONSENT_RETRIES times, then the
   * error is thrown.
   */
  async #postConsentBulk<T>(path: string, body: unknown): Promise<T> {
    const key = uuid();
    for (let attempt = 0; ; attempt++) {
      try {
        return (await this.#c.send<T>("POST", path, body, key)) as T;
      } catch (e) {
        if (!(e instanceof RateLimitError) || attempt >= CONSENT_RETRIES) throw e;
        const secs = e.retryAfter ?? Math.ceil((e.retryAfterMs ?? 0) / 1000);
        await (this.#c.o.sleep ?? defaultSleep)(Math.max(1, secs) * 1000);
      }
    }
  }

  /**
   * The imported events that have not been processed yet (GET /v1/import/status; property secret
   * or bearer only): how many wait, since when, how many were processed in the last minute and when
   * the queue would be empty at that pace. A backfill that sends faster than the engine drains is
   * refused with `429` scope `import_backlog` once `queued` is above `import.maxBacklogEvents`.
   */
  async importStatus(): Promise<ImportStatus> {
    if (this.#c.o.disabled)
      return {
        queued: 0,
        oldestQueuedAt: null,
        processedLastMinute: 0,
        estimatedSecondsToDrain: 0,
      };
    return this.#c.send<ImportStatus>("GET", ROUTES.importStatus);
  }

  /**
   * Ranks catalog items for a subject (docs/recommendations.md). The body is the same on the edge,
   * the management API and every SDK. Not empty for a non-empty catalog unless you ask for it: an
   * unknown or unconsented subject gets trending, then popular, then newest (or your `fallbacks`),
   * and `fallback` says why. `fallbacks: []` and `minItems` can make the answer empty.
   * Report `recommendation_shown` / `recommendation_clicked` / `recommendation_converted` with
   * the returned `recId` to get the per-strategy report.
   *
   * Without a `subject` (and with options a query can carry) the call is `GET /v1/recommend`: the
   * answer is the same for everyone, so the client keeps up to 100 of them for the `max-age` the
   * edge sent and revalidates with `If-None-Match` (`recommendCache: false` turns that off). A
   * cached answer carries the same `recId` as when it was fetched. Answers that read nothing
   * personal are not billed as lookups.
   *
   * One attempt, never retried, ended after `timeoutMs` (default `recommendTimeoutMs`, 1000 ms). A
   * 429, a 5xx, a timeout and a network error do not throw: the answer is `{ items: [], fallback:
   * "unavailable", personalized: false, error: { status, code } }` and `onError` gets the failure
   * (op `recommend`). A 400, 401, 403, 404, 413 or 421 throws, since it is a mistake in the
   * integration. `throwOnError: true` (here or in the client options) throws for everything.
   */
  async recommend(req: RecommendRequest): Promise<Recommended> {
    const c = this.#c;
    if (c.o.disabled) return { items: [] } as unknown as RecommendResponse;
    const { timeoutMs, throwOnError, ...body } = req;
    const wait = timeoutMs ?? c.o.recommendTimeoutMs ?? RECOMMEND_TIMEOUT_MS;
    if (!Number.isInteger(wait) || wait < 20 || wait > 60_000)
      throw new TypeError("timeoutMs must be an integer from 20 to 60000");
    const strict = throwOnError ?? c.o.throwOnError === true;
    // the edge answers 50 ms before this client gives up (RC-77); it takes 20..5000
    const edgeMs =
      wait - ABORT_MARGIN_MS >= 20 ? Math.min(wait - ABORT_MARGIN_MS, 5000) : undefined;
    // no subject: the answer is the same for everyone, so GET it and let the client cache keep it;
    // a call that sets timeoutMs is a POST (the deadline rides in the body)
    // links are one answer's own (a new recId and token set each time): never the shared GET
    const query =
      timeoutMs === undefined && req.links === undefined ? recommendQuery(body) : undefined;
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One attempt, no retry. The race also ends a fetch that ignores the abort signal.
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctl.abort();
        reject(new BivrothaError(0, `no answer within timeoutMs (${wait})`, "timeout"));
      }, wait);
    });
    const run = async (): Promise<Recommended> => {
      if (query !== undefined) return c.recommendGet(query, ctl.signal);
      const res = await c.raw(
        "POST",
        ROUTES.recommend,
        edgeMs === undefined ? body : { ...body, timeoutMs: edgeMs },
        undefined,
        ctl.signal,
        false,
        0,
        undefined,
        true,
      );
      return withReadMeta(JSON.parse(await res.text()) as RecommendResponse, res.headers);
    };
    const attempt = run();
    attempt.catch(() => {}); // a call that lost the race to the timer must not reject unseen
    try {
      return await Promise.race([attempt, expired]);
    } catch (e) {
      // 400, 401, 403, 404, 413 and 421 are mistakes in the integration: always thrown
      const err =
        e instanceof BivrothaError
          ? e
          : new BivrothaError(0, e instanceof Error ? e.message : String(e), "network_error");
      const outage =
        err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;
      if (strict || !outage) throw e instanceof BivrothaError ? e : err;
      c.report(err, { op: "recommend" });
      return {
        items: [],
        fallback: "unavailable",
        personalized: false,
        error: { status: err.status, code: err.code },
        ...(req.slot === undefined ? {} : { slot: req.slot }),
      } as unknown as RecommendResponse;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Pages through one ranked list (RC-50): the first request goes out with `paging: true`, each
   * following one with the previous answer's `nextCursor`, and every page is yielded until the last
   * (which has no `nextCursor`). `limit` (1 to 100) is the page size, so a list reaches up to 1000
   * items. A list that expired meanwhile (`410 cursor_expired`) throws; start again.
   *
   * ```ts
   * for await (const page of bv.recommendPages({ slot: "grid", subject, limit: 24 })) render(page.items);
   * ```
   */
  async *recommendPages(
    req: Omit<RecommendRequest, "paging" | "cursor">,
  ): AsyncGenerator<RecommendResponse, void, undefined> {
    let page: RecommendResponse = await this.recommend({ ...req, paging: true });
    yield page;
    const next: Pick<RecommendRequest, "limit" | "fields" | "subject"> = {};
    if (req.limit !== undefined) next.limit = req.limit;
    if (req.fields !== undefined) next.fields = req.fields;
    if (req.subject !== undefined) next.subject = req.subject;
    while (page.nextCursor) {
      page = await this.recommend({ ...next, cursor: page.nextCursor });
      yield page;
    }
  }

  /**
   * Several rails in one call (RC-48, POST /v1/recommend/batch): the person is stated once, each
   * of one to ten `requests` is a recommend body. `results` has one entry per rail, in order: the
   * rail's answer, or `{ error, message, fields }` when that rail alone was refused (an unknown
   * slot, a bad `limit`), so one bad rail does not fail the page. The call is one lookup however
   * many rails it holds. `dedupe: true` runs the rails in order and keeps an item in the first
   * rail that picks it.
   */
  recommendBatch(req: RecommendBatchRequest): Promise<RecommendBatchResponse> {
    if (this.#c.o.disabled)
      return Promise.resolve({
        personalized: false,
        results: req.requests.map(() => ({ items: [] })),
      } as unknown as RecommendBatchResponse);
    return this.#c.send("POST", ROUTES.recommendBatch, req);
  }

  /**
   * What visitors like this one went on to do (docs/lookalikes.md): conversion, AOV, categories,
   * next items, channel and send hour, aggregated over at least 50 similar past visitors. Works for
   * a visitor never seen before from `context` alone. No subject is attached unless you pass one.
   */
  lookalike(
    context?: LookalikeContext,
    options: LookalikeOptions = {},
  ): Promise<LookalikeResponse & ReadMeta> {
    if (this.#c.o.disabled) return Promise.resolve({ status: "insufficient_support" });
    const { timeoutMs, ...rest } = options;
    return this.#c.read("POST", ROUTES.lookalike, lookalikeBody({ ...rest, context }), timeoutMs);
  }

  /**
   * One prediction model's score for up to 100 subjects in one call, in the order given
   * (docs/audiences-journeys-predictions.md, "Reading scores"). Each entry is `scored`, or
   * `not_scored` with a `reason`; an id nobody knows is `unknown_subject`, not an error. An unknown
   * model rejects with 404 `model_not_found`.
   */
  scores(name: string, subjects: string[]): Promise<ScoreLookup> {
    if (!name) return Promise.reject(new TypeError("scores: name is required"));
    if (subjects.length < 1 || subjects.length > 100)
      return Promise.reject(new RangeError("scores: 1 to 100 subjects per call"));
    if (this.#c.o.disabled) return Promise.resolve({ name, scores: [] });
    return this.#c.send("POST", ROUTES.predictionScoresLookup, { name, subjects });
  }

  /**
   * How similar a subject or context is to a seed (segment, audience, list, `best_customers`).
   * Seeds with an exclude group (RC-102) also answer `similarity` and `excludeSimilarity`; the
   * score is their difference.
   */
  lookalikeScore(
    seed: string,
    options: LookalikeScoreOptions = {},
  ): Promise<LookalikeScoreResponse> {
    if (!seed) return Promise.reject(new TypeError("lookalikeScore: seed is required"));
    if (this.#c.o.disabled) return Promise.resolve({ status: "insufficient_support" });
    return this.#c.send("POST", ROUTES.lookalikeScore, lookalikeBody({ seed, ...options }));
  }

  readonly segments = {
    /**
     * Whether a subject is in a segment, and since when. An audience evaluated per group
     * (`definition.parameter: "group"`) needs `group`: the answer is about that group, and a call
     * without it rejects with 422 `group_required` (400 `not_parameterised` for any other audience
     * given a group).
     */
    isMember: async (
      segmentId: string,
      subject: string,
      where: { country?: string; subdivision?: string; group?: string; timeoutMs?: number } = {},
    ): Promise<
      {
        member: boolean;
        since?: string;
        enteredAt?: string;
        group?: string;
        personalized?: boolean;
      } & ReadMeta
    > => {
      if (this.#c.o.disabled) return { member: false };
      const q = new URLSearchParams();
      if (where.group) q.set("group", where.group);
      if (where.country) q.set("country", where.country);
      if (where.country && where.subdivision) q.set("subdivision", where.subdivision);
      const r = await this.#c.read<{
        member?: boolean;
        since?: string;
        enteredAt?: string;
        group?: string;
        personalized?: boolean;
      }>(
        "GET",
        ROUTES.audienceMember
          .replace("{id}", encodeURIComponent(segmentId))
          .replace("{subject}", encodeURIComponent(subject)) + (q.toString() ? `?${q}` : ""),
        undefined,
        where.timeoutMs,
      );
      return {
        member: !!r?.member,
        ...(r?.enteredAt || r?.since ? { since: r.enteredAt ?? r.since } : {}),
        ...(r?.enteredAt ? { enteredAt: r.enteredAt } : {}),
        ...(r?.group ? { group: r.group } : {}),
        ...(r?.fallback ? { fallback: r.fallback } : {}),
        ...(r?.reason ? { reason: r.reason, personalized: false } : {}),
        ...(r?.serverTiming ? { serverTiming: r.serverTiming } : {}),
      };
    },
    /**
     * Which of the subjects are in the audience now, in as many calls of up to 1,000 as it takes
     * (a server key; each call counts one lookup per 100 subjects). People are resolved through the
     * identity graph and consent is applied: `denied` counts members left out by consent.
     */
    checkMembers: async (
      audienceId: string,
      subjects: readonly string[],
    ): Promise<{
      audienceId: string;
      checked: number;
      members: { subject: string; enteredAt: string }[];
      denied: number;
    }> => {
      const out = {
        audienceId,
        checked: 0,
        members: [] as { subject: string; enteredAt: string }[],
        denied: 0,
      };
      if (this.#c.o.disabled) return out;
      const distinct = [...new Set(subjects)];
      for (let at = 0; at < distinct.length; at += 1000) {
        const r = await this.#c.send<typeof out>(
          "POST",
          ROUTES.audienceMembersCheck.replace("{id}", encodeURIComponent(audienceId)),
          { subjects: distinct.slice(at, at + 1000) },
        );
        out.checked += r.checked;
        out.denied += r.denied;
        out.members.push(...r.members);
      }
      return out;
    },
  };

  readonly consent = {
    /**
     * Stored consent for a subject (CON-4), with the value per purpose in `state` (CS-16).
     * `propertyId` reads as that property sees the person (CS-13); `region` judges the defaults.
     */
    get: (
      subject: string,
      o: { propertyId?: string; region?: string } = {},
    ): Promise<ConsentState> => {
      const q = new URLSearchParams();
      if (o.propertyId) q.set("propertyId", o.propertyId);
      if (o.region) q.set("region", o.region);
      return this.#c.send(
        "GET",
        ROUTES.consent.replace("{subject}", encodeURIComponent(subject)) +
          (q.toString() ? `?${q}` : ""),
      );
    },
    /**
     * Records the purposes a subject granted (and, optionally, denied) in your own UI. Denials
     * withdraw the purpose and what was derived from it.
     */
    set: async (
      subject: string,
      purposes: readonly Purpose[],
      o: {
        deny?: readonly Purpose[];
        noticeVersion?: string;
        /** Where the person answered: a country ("US") or country-subdivision ("CA-QC"). Stored with the answer (CS-10). */
        region?: string;
        bannerVariant?: string;
        /**
         * The person's Global Privacy Control signal (CS-4): true stores it, so every later event
         * and read is judged with it; false clears it. With no purposes and no deny, only the
         * signal is stored.
         */
        gpc?: boolean;
        /**
         * Opts the person out of sale or sharing (CS-83) as a stored state: advertising, research
         * and clean_room use is refused whatever else is granted, until `saleShareOptIn`. A
         * denial of those purposes sets it in a region whose policy is opt_out as well.
         */
        saleShareOptOut?: boolean;
        /**
         * The explicit opt-in that clears the stored opt-out: needs `noticeVersion` and a grant
         * of advertising, research or clean_room in the same call.
         */
        saleShareOptIn?: boolean;
        /**
         * The person's age band (CS-62). Below `adult` makes them a minor: advertising, research
         * and clean_room are refused and the scopes that sell, share or contribute are denied;
         * below the age of consent every purpose that needs consent needs a `guardian`. A call
         * with only `ageBand` stores it and sends no grant.
         */
        ageBand?: AgeBand;
        /**
         * A parent or guardian answering for the person: the grant is recorded as a parental
         * receipt. Needs a below-adult `ageBand` and a grant of a purpose a minor can have.
         */
        guardian?: Guardian;
        /**
         * Where the answer holds (CS-13): `property` (the property of this key) or `org` (every
         * property of the org). Without it the org's default scope applies.
         */
        scope?: ConsentScope;
        /**
         * Resolves once the change is in force (CS-15) with `state`; throws
         * ConsentWaitTimeoutError (carrying `changeId`) if it is not within the wait. `true`
         * waits up to 5 s, a number up to that many milliseconds (at most 10000).
         */
        wait?: ConsentWait;
        /**
         * Signs the write with a key registered for the property (`PUT /api/v1/consent/cmp-keys`,
         * use `api` or `any`) so it is verified: it can lift an erasure tombstone, and what it
         * grants reaches destinations and exports that need verified consent (CS-23). The
         * private key stays here; the response has `verified: "pending"`. Unsigned writes answer
         * `verified: "no"` with `limits`.
         */
        sign?: ConsentSigner;
      } = {},
    ): Promise<(ConsentSetResult & { gpc?: boolean }) | undefined> => {
      if (this.#c.o.disabled) return undefined;
      const { deny, sign, wait, ...rest } = o;
      // a signed write sends short names and signs exactly what it sends
      const name = (p: string) => (sign ? (purposeName(p) ?? purposeWire(p)) : purposeWire(p));
      const grant = purposes.map(name);
      const denied = deny?.map(name);
      const proof = sign
        ? await signConsent(sign, {
            subject,
            noticeVersion: o.noticeVersion ?? "api",
            grant,
            ...(denied ? { deny: denied } : {}),
          })
        : {};
      return applied(
        await this.#c.send<(ConsentSetResult & { gpc?: boolean }) | undefined>(
          "PUT",
          ROUTES.consent.replace("{subject}", encodeURIComponent(subject)) + waitQuery(wait),
          {
            ...(purposes.length || !("gpc" in o || "saleShareOptOut" in o || "ageBand" in o)
              ? { grant }
              : {}),
            ...(denied ? { deny: denied } : {}),
            ...rest,
            ...proof,
          },
          uuid(),
        ),
        wait,
      );
    },
    /**
     * Withdraws purposes (all when omitted): collection stops and derived data is dropped (CON-6).
     * `erase: true` also deletes the subject's raw events and tombstones it, like a deletion request.
     */
    revoke: async (
      subject: string,
      purposes?: readonly Purpose[],
      // scope "group:<id>" revokes that group's opt-in receipts only (no purposes, no erase)
      o: {
        erase?: boolean;
        /**
         * `property` revokes on this key's property only; `org` on every property (CS-13). With
         * `erase: true`, `property` erases the person from this key's property alone (events,
         * identifiers, receipts, trait contributions) and keeps the profile for the org's other
         * properties; `org` or none erases from every property (CS-38).
         */
        scope?: ConsentScope | `group:${string}`;
        /** Revokes on every property of the org, whatever the default scope (CS-Q16). */
        allProperties?: boolean;
        /** Resolves once the revoke is in force (CS-15); see `consent.set`. */
        wait?: ConsentWait;
      } = {},
    ): Promise<RevokeResult | undefined> => {
      if (this.#c.o.disabled) return undefined;
      const { wait, ...body } = o;
      return applied(
        await this.#c.send<RevokeResult | undefined>(
          "POST",
          ROUTES.consentRevoke + waitQuery(wait),
          { subject, ...(purposes ? { purposes: purposes.map(purposeWire) } : {}), ...body },
          uuid(),
        ),
        wait,
      );
    },
    /**
     * Records many people's answers at once (CS-20, `POST /v1/consent/batch`; needs scope
     * consent:write): a backfill of what people agreed to before you used Bivrotha. `rows` is any
     * iterable (or async iterable); it is sent in requests of at most 1,000 rows. A row is judged on
     * its own: a bad one comes back in `rows` with its `index` in your iterable, the `code` and the
     * `fields` that refused it, and never fails the others. A row refused because the queue was down
     * or the rate limit applied is sent again (`retries`, default 3); a whole request answered 429 is
     * waited out for its Retry-After. Sending a row again is safe: the same `id` is the same change.
     * Put `collectedAt` (RFC 3339 or a Date) on each row to keep when the person really answered.
     * Rows take the purposes as `grant` / `deny` lists or a `purposes` map.
     */
    setBatch: (
      rows: Iterable<ConsentBatchRow> | AsyncIterable<ConsentBatchRow>,
      o: ConsentBatchOptions = {},
    ): Promise<ConsentBatchResult> => {
      if (this.#c.o.disabled) return Promise.resolve({ accepted: 0, rejected: 0, rows: [] });
      return sendConsentBatch(
        rows,
        (chunk) => this.#postConsentBulk<ConsentBatchResult>(ROUTES.consentBatch, { rows: chunk }),
        (ms) => (this.#c.o.sleep ?? defaultSleep)(ms),
        o,
      );
    },
    /** The plan's name for `setBatch`: every server SDK exposes it as `setConsentBatch(rows)`. */
    setConsentBatch: (
      rows: Iterable<ConsentBatchRow> | AsyncIterable<ConsentBatchRow>,
      o: ConsentBatchOptions = {},
    ): Promise<ConsentBatchResult> => this.consent.setBatch(rows, o),
    /**
     * What many people have agreed to (CS-20, `POST /v1/consent/lookup`; needs scope consent:read),
     * in the order you asked, 1,000 to a request. A person nothing is known about comes back as
     * `found: false`, never as an error. `region` judges the region defaults.
     */
    lookup: (
      subjects: Iterable<string> | AsyncIterable<string>,
      o: { region?: string } = {},
    ): Promise<ConsentLookupResult[]> =>
      this.#c.o.disabled
        ? Promise.resolve([])
        : lookupConsentChunked(subjects, async (chunk) => {
            const r = await this.#postConsentBulk<{ results: ConsentLookupResult[] }>(
              ROUTES.consentLookup,
              { subjects: chunk, ...(o.region ? { region: o.region } : {}) },
            );
            return r.results;
          }),
    /** The plan's name for `lookup`: every server SDK exposes it as `lookupConsent(subjects)`. */
    lookupConsent: (
      subjects: Iterable<string> | AsyncIterable<string>,
      o: { region?: string } = {},
    ): Promise<ConsentLookupResult[]> => this.consent.lookup(subjects, o),
    /** Where a change stands (CS-34): the `changeId` a revoke, a consent write or a webhook returned. Needs scope consent:read. */
    change: (changeId: string): Promise<ConsentChange> =>
      this.#c.send("GET", ROUTES.consentChange.replace("{changeId}", encodeURIComponent(changeId))),
    /** The plan's name for `change`: every server SDK exposes it as `getConsentChange(changeId)`. */
    getConsentChange: (changeId: string): Promise<ConsentChange> => this.consent.change(changeId),
    /**
     * Polls `change` until no effect is pending (status completed or failed) and returns it.
     * Rejects with the last read when `timeoutMs` (default 15 minutes, the longest published
     * removal window of an event receiver or an ad audience) passes first.
     */
    waitForChange: async (
      changeId: string,
      o: { timeoutMs?: number; intervalMs?: number } = {},
    ): Promise<ConsentChange> => {
      const end = Date.now() + (o.timeoutMs ?? 900_000);
      for (;;) {
        const c = await this.consent.change(changeId);
        if (c.status !== "pending") return c;
        if (Date.now() >= end) throw new Error(`consent change ${changeId} is still pending`);
        await new Promise((r) => setTimeout(r, o.intervalMs ?? 2000));
      }
    },
  };

  readonly catalog = {
    /**
     * Upserts recommendation catalog items (REC-1) with this client's server key, in chunks of
     * 1000 (the route's limit). mode "replace" deletes the items not sent: a catalog of more than
     * one chunk goes through a replace session (REC-3), so nothing is deleted until every chunk
     * is in, and a failed chunk aborts the session.
     */
    upsert: async (
      items: readonly CatalogItemInput[],
      o: {
        catalog?: string;
        mode?: "upsert" | "replace";
        /** MK-20: `actions` makes the catalog one of actions (the first write decides; it never changes after). Needed to write eligibleWhen, doneWhen or goal. */
        kind?: "items" | "actions";
        /** replace only: replace one owner's items, leaving every other owner's alone (RC-37) */
        owner?: string;
        /** replace only: accept a replace that would delete too much, or an empty one (RC-38) */
        force?: boolean;
        /** replace session only: abort another open session of the same scope and take its place */
        takeover?: boolean;
        /** replace only (RC-Q3): also delete the signal rows of the deleted items; always uses a replace session */
        purgeSignals?: boolean;
        /** MK-44: `profile_only` or `none` stores the items without letting their changes start journeys (a history load) */
        effects?: CatalogEffects;
      } = {},
    ): Promise<{
      upserted: number;
      /** Accepted items identical to the stored ones: counted in `upserted`, not written (RC-46). */
      unchanged?: number;
      deleted?: number;
      purged?: { pairs: number; popularity: number; interactions: number };
      skipped?: CatalogSkipped[];
    }> => {
      if (this.#c.o.disabled || items.length === 0) return { upserted: 0 };
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      const url = `${base}/api/v1/catalogs/items`;
      const catalog = o.catalog ?? "default";
      const step = items.some((x) => x.vectors) ? 200 : 1000; // 200 vectors of 1024 numbers stay under the 8 MB cap
      const session = o.mode === "replace" && (items.length > step || o.purgeSignals === true);
      // a 409 replace_session_open or replace_would_delete_too_much reaches the caller unchanged
      const scope = o.mode === "replace" && o.owner ? { owner: o.owner } : {};
      const force = o.mode === "replace" && o.force ? { force: true } : {}; // else 400 force_needs_replace
      let replaceId: string | undefined;
      if (session) {
        const r = await this.#c.send<{ replaceId: string }>(
          "POST",
          `${url}/replace`,
          { catalog, ...scope, ...(o.takeover ? { takeover: true } : {}) },
          uuid(),
        );
        replaceId = r.replaceId;
      }
      let upserted = 0;
      let unchanged: number | undefined;
      let deleted: number | undefined;
      let purged: { pairs: number; popularity: number; interactions: number } | undefined;
      const skipped: CatalogSkipped[] = [];
      try {
        for (let i = 0; i < items.length; i += 1000) {
          const body = {
            catalog,
            mode: o.mode ?? "upsert",
            ...(o.kind ? { kind: o.kind } : {}),
            items: items.slice(i, i + step),
            ...(replaceId ? { replaceId } : { ...scope, ...force }),
            ...(o.effects && o.effects !== "all" ? { effects: o.effects } : {}),
          };
          const r = await this.#c.send<{
            upserted?: number;
            unchanged?: number;
            deleted?: number;
            skipped?: CatalogSkipped[];
          }>("PUT", url, body, uuid());
          upserted += r?.upserted ?? 0;
          if (r?.unchanged !== undefined) unchanged = (unchanged ?? 0) + r.unchanged;
          if (r?.deleted !== undefined) deleted = r.deleted;
          if (r?.skipped) skipped.push(...r.skipped);
        }
        if (replaceId) {
          const c = await this.#c.send<{
            deleted: number;
            purged?: { pairs: number; popularity: number; interactions: number };
          }>(
            "POST",
            `${url}/replace/commit`,
            { catalog, replaceId, ...force, ...(o.purgeSignals ? { purgeSignals: true } : {}) },
            uuid(),
          );
          deleted = c.deleted;
          purged = c.purged;
        }
      } catch (e) {
        if (replaceId) {
          const q = `replaceId=${encodeURIComponent(replaceId)}`;
          await this.#c.send("DELETE", `${url}/replace?${q}`, undefined, uuid()).catch(() => {});
        }
        throw e;
      }
      return {
        upserted,
        ...(unchanged === undefined ? {} : { unchanged }),
        ...(deleted === undefined ? {} : { deleted }),
        ...(purged ? { purged } : {}),
        ...(skipped.length ? { skipped } : {}),
      };
    },
    /** MK-20: the actions of a catalog of kind `actions` with the lift the daily job measured (GET /catalogs/actions). */
    listActions: async (
      catalog = "default",
    ): Promise<{ catalog: string; kind: "items" | "actions"; actions: ActionListed[] }> => {
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      return this.#c.send<{ catalog: string; kind: "items" | "actions"; actions: ActionListed[] }>(
        "GET",
        `${base}/api/v1/catalogs/actions?catalog=${encodeURIComponent(catalog)}`,
      );
    },
    /**
     * Changes catalog items in place (RC-24), in chunks of 1000: a field you send is set, `null`
     * clears it, a field you leave out is kept, `attributes` merge by key. Never creates an item:
     * ids the catalog does not hold are returned in `notFound`. `skipped` lists writes the
     * ordering guard refused (a patch with `updatedAt` or `version` older than the stored one).
     */
    patch: async (
      items: readonly CatalogPatchInput[],
      o: { catalog?: string } = {},
    ): Promise<{ updated: number; notFound: string[]; skipped?: CatalogSkipped[] }> => {
      if (this.#c.o.disabled || items.length === 0) return { updated: 0, notFound: [] };
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      const catalog = o.catalog ?? "default";
      let updated = 0;
      const notFound: string[] = [];
      const skipped: CatalogSkipped[] = [];
      for (let i = 0; i < items.length; i += 1000) {
        const r = await this.#c.send<{
          updated?: number;
          notFound?: string[];
          skipped?: CatalogSkipped[];
        }>(
          "PATCH",
          `${base}/api/v1/catalogs/items`,
          { catalog, items: items.slice(i, i + 1000) },
          uuid(),
        );
        updated += r?.updated ?? 0;
        notFound.push(...(r?.notFound ?? []));
        if (r?.skipped) skipped.push(...r.skipped);
      }
      return { updated, notFound, ...(skipped.length ? { skipped } : {}) };
    },
    /**
     * Deletes catalog items (RC-37): by `ids` (chunks of 1000), or every item matching `filter`
     * (`owner`, `category`, `brand`, `available`, `taxonomySource`, `updatedBefore`; at least one).
     * With `dryRun` nothing is deleted and `wouldDelete` is the count a real delete would remove.
     * With `purgeSignals` (ids only, RC-Q3) the co-visit, co-buy, popularity and view/purchase rows of
     * the ids are deleted too and the answer carries `purged`; use it for an id that will be reused for
     * something else (409 `item_in_other_catalog` when another catalog holds one of the ids).
     * With `reason: "sold"` (ids only, MK-44) each delete is logged as a sale, which starts the
     * journeys whose entry is a sold change; the default `removed` starts none.
     */
    delete: async (
      o:
        | {
            catalog?: string;
            ids: readonly string[];
            purgeSignals?: boolean;
            reason?: "removed" | "sold";
          }
        | {
            catalog?: string;
            filter: {
              owner?: string;
              category?: string;
              brand?: string;
              available?: boolean;
              taxonomySource?: "auto" | "manual" | "mapped" | "none";
              updatedBefore?: string;
            };
            dryRun?: boolean;
          },
    ): Promise<{
      catalog: string;
      deleted?: number;
      wouldDelete?: number;
      purged?: { pairs: number; popularity: number; interactions: number };
    }> => {
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      const catalog = o.catalog ?? "default";
      const url = `${base}/api/v1/catalogs/items`;
      if ("filter" in o)
        return this.#c.send(
          "DELETE",
          url,
          { catalog, filter: o.filter, ...(o.dryRun ? { dryRun: true } : {}) },
          uuid(),
        );
      let deleted = 0;
      const purged = { pairs: 0, popularity: 0, interactions: 0 };
      for (let i = 0; i < o.ids.length; i += 1000) {
        const r = await this.#c.send<{ deleted?: number; purged?: typeof purged }>(
          "DELETE",
          url,
          {
            catalog,
            ids: o.ids.slice(i, i + 1000),
            ...(o.purgeSignals ? { purgeSignals: true } : {}),
            ...(o.reason === "sold" ? { reason: "sold" } : {}),
          },
          uuid(),
        );
        deleted += r?.deleted ?? 0;
        purged.pairs += r?.purged?.pairs ?? 0;
        purged.popularity += r?.purged?.popularity ?? 0;
        purged.interactions += r?.purged?.interactions ?? 0;
      }
      return { catalog, deleted, ...(o.purgeSignals ? { purged } : {}) };
    },
    /**
     * What up to 100 items would be mapped to, with the nodes, weights and the rule or words behind
     * each (RC-41). Nothing is stored.
     */
    preview: (items: readonly CatalogItemInput[]): Promise<{ items: CatalogMapPreview[] }> => {
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      return this.#c.send("POST", `${base}/api/v1/catalogs/items/preview`, { items }, uuid());
    },
    /**
     * Maps a catalog's items again with the current category map and synonyms (RC-41), page by page
     * until the catalog is done. Items you gave a taxonomy are left alone.
     */
    remap: async (
      o: { catalog?: string; limit?: number } = {},
    ): Promise<{ catalog: string; remapped: number; changed: number }> => {
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      const catalog = o.catalog ?? "default";
      let remapped = 0;
      let changed = 0;
      let cursor: string | null | undefined;
      do {
        const r: { remapped: number; changed: number; nextCursor: string | null } =
          await this.#c.send(
            "POST",
            `${base}/api/v1/catalogs/remap`,
            { catalog, ...(o.limit ? { limit: o.limit } : {}), ...(cursor ? { cursor } : {}) },
            uuid(),
          );
        remapped += r.remapped;
        changed += r.changed;
        cursor = r.nextCursor;
      } while (cursor);
      return { catalog, remapped, changed };
    },
    /**
     * The org's catalog triggers (RC-93): item_price_dropped, item_back_in_stock, item_sold,
     * new_item_from_followed_owner and item_matched, each with its switch, settings, lag and the
     * counters of the last 24 hours and 7 days (read, sent, left out by reason).
     */
    triggers: (): Promise<CatalogTriggers> => {
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      return this.#c.send("GET", `${base}/api/v1/catalogs/triggers`);
    },
    /**
     * Switches catalog triggers on or off and sets who is told and how often (RC-93). Each trigger
     * named is replaced, the others are unchanged; `subjectCap` is the cap across all triggers.
     * A person is told only with consent for the trigger's purpose.
     */
    setTriggers: (o: {
      triggers?: Partial<Record<CatalogTriggerName, CatalogTriggerSettings>>;
      subjectCap?: CatalogTriggerCap;
    }): Promise<CatalogTriggers> => {
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      return this.#c.send("PUT", `${base}/api/v1/catalogs/triggers`, o);
    },
    /**
     * What consented people are interested in against what a catalog has for sale (RC-112), per
     * taxonomy node, brand and size, highest interest per live item first. A daily aggregate; a
     * value with fewer than 50 subjects behind it is never in it. `dimension` limits the answer to
     * one; page with `cursor` (the `nextCursor` of the page before).
     */
    demand: (
      o: {
        catalog?: string;
        dimension?: "taxonomy" | "brand" | "size";
        minInterested?: number;
        limit?: number;
        cursor?: string;
      } = {},
    ): Promise<CatalogDemand> => {
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      const q = new URLSearchParams({ catalog: o.catalog ?? "default" });
      if (o.dimension) q.set("dimension", o.dimension);
      if (o.minInterested !== undefined) q.set("minInterested", String(o.minInterested));
      if (o.limit !== undefined) q.set("limit", String(o.limit));
      if (o.cursor) q.set("cursor", o.cursor);
      return this.#c.send("GET", `${base}/api/v1/recommend/demand?${q}`);
    },
    /**
     * Queues an import of a file at an https url into a catalog (RC-27) and answers the job at
     * once; follow it with `importStatus` or `waitForImport`.
     */
    import: (
      o: CatalogImportOptions,
    ): Promise<{ id: string; status: "queued"; statusUrl: string }> => {
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      return this.#c.send("POST", `${base}/api/v1/catalogs/items/import`, o, uuid());
    },
    /**
     * What the catalog log detected, oldest first (MK-44): created, price_dropped, back_in_stock,
     * sold and the rest. Page with `after` (the last `changeId` you read); `nextAfter` is set while
     * more follow. Journeys with a `catalog` entry read the same log.
     */
    changes: (
      o: { catalog?: string; kind?: CatalogChange["change"]; after?: number; limit?: number } = {},
    ): Promise<{ items: CatalogChange[]; nextAfter: number | null }> => {
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      const q = new URLSearchParams();
      if (o.catalog) q.set("catalog", o.catalog);
      if (o.kind) q.set("kind", o.kind);
      if (o.after !== undefined) q.set("after", String(o.after));
      if (o.limit !== undefined) q.set("limit", String(o.limit));
      return this.#c.send("GET", `${base}/api/v1/catalogs/changes?${q}`);
    },
    /** The import's status and counters (`progress`). */
    importStatus: (id: string): Promise<CatalogImport> => {
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      const q = `id=${encodeURIComponent(id)}`;
      return this.#c.send("GET", `${base}/api/v1/catalogs/items/import?${q}`);
    },
    /**
     * Polls until the import has ended and resolves it (succeeded, failed or cancelled: check
     * `status`). Rejects after timeoutMs (default 1 hour); the import keeps running.
     */
    waitForImport: async (
      id: string,
      o: { timeoutMs?: number; intervalMs?: number } = {},
    ): Promise<CatalogImport> => {
      const sleep = this.#c.o.sleep ?? defaultSleep;
      const until = Date.now() + (o.timeoutMs ?? 3_600_000);
      for (;;) {
        const imp = await this.catalog.importStatus(id);
        if (imp.status !== "queued" && imp.status !== "running") return imp;
        const left = until - Date.now();
        if (left <= 0) throw new Error(`catalog import ${id} is still ${imp.status}`);
        await sleep(Math.min(o.intervalMs ?? 2000, left));
      }
    },
    /**
     * The live listings of one item on its channels (MK-72). `put` replaces the item's offers (the same
     * set can be sent as `offers` on `catalog.upsert`); while an item has offers it is available when any
     * offer is. `channels` lists the channels a catalog's offers are on, for a picker.
     */
    offers: {
      /** The offers of one item with its availability (404 when the item does not exist). */
      get: (id: string, o: { catalog?: string } = {}): Promise<CatalogItemOffers> => {
        const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
        const q = new URLSearchParams({ catalog: o.catalog ?? "default", id });
        return this.#c.send("GET", `${base}/api/v1/catalogs/offers?${q}`);
      },
      /** Replaces the item's offers (at most 32; `[]` removes them) and returns the item's offers and availability. */
      put: (
        id: string,
        offers: readonly CatalogOffer[],
        o: { catalog?: string } = {},
      ): Promise<CatalogItemOffers> => {
        const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
        return this.#c.send(
          "PUT",
          `${base}/api/v1/catalogs/offers`,
          { catalog: o.catalog ?? "default", id, offers },
          uuid(),
        );
      },
      /** Removes the item's offers on one channel, or only the one with `externalId`; 404 when there are none. */
      delete: (
        id: string,
        channel: string,
        o: { catalog?: string; externalId?: string } = {},
      ): Promise<{ catalog: string; id: string; channel: string; removed: number }> => {
        const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
        const q = new URLSearchParams({ catalog: o.catalog ?? "default", id, channel });
        if (o.externalId) q.set("externalId", o.externalId);
        return this.#c.send("DELETE", `${base}/api/v1/catalogs/offers?${q}`, undefined, uuid());
      },
      /** The channels a catalog's offers are on, with how many offers each holds and how many are available. */
      channels: (
        o: { catalog?: string } = {},
      ): Promise<{
        catalog: string;
        channels: { channel: string; offers: number; available: number }[];
      }> => {
        const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
        return this.#c.send(
          "GET",
          `${base}/api/v1/catalogs/offers?${new URLSearchParams({ catalog: o.catalog ?? "default" })}`,
        );
      },
    },
    /**
     * Sets `available` (and optionally `stock`) of items, or of one channel's listing (MK-73), in chunks
     * of 1000. Server credentials and a key with the scope `write:catalog`. The next recommend call
     * leaves a sold item out; `unknown` holds ids the catalog does not hold (nothing is created).
     */
    setAvailability: async (
      items: readonly CatalogAvailabilityInput[],
      o: { catalog?: string } = {},
    ): Promise<CatalogAvailabilityResult> => {
      const catalog = o.catalog ?? "default";
      const out: CatalogAvailabilityResult = { catalog, updated: 0, unknown: [], appliedAt: null };
      if (this.#c.o.disabled) return out;
      for (let i = 0; i < items.length; i += 1000) {
        const r = await this.#c.send<Partial<CatalogAvailabilityResult>>(
          "POST",
          ROUTES.catalogAvailability,
          { catalog, items: items.slice(i, i + 1000) },
          uuid(),
        );
        out.updated += r?.updated ?? 0;
        out.unknown.push(...(r?.unknown ?? []));
        out.appliedAt = r?.appliedAt ?? out.appliedAt;
      }
      return out;
    },
    /**
     * Reports views and saves another system counted (MK-76), in chunks of 1000: stored apart from
     * your events and blended into `popular` and `trending` at the catalog's `externalSignalWeight`.
     */
    putSignals: async (
      signals: readonly CatalogSignalInput[],
      o: { catalog?: string } = {},
    ): Promise<{ catalog: string; stored: number; unknown: string[] }> => {
      const catalog = o.catalog ?? "default";
      const out = { catalog, stored: 0, unknown: [] as string[] };
      if (this.#c.o.disabled) return out;
      const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
      for (let i = 0; i < signals.length; i += 1000) {
        const r = await this.#c.send<{ stored?: number; unknown?: string[] }>(
          "PUT",
          `${base}/api/v1/catalogs/items/signals`,
          { catalog, signals: signals.slice(i, i + 1000) },
          uuid(),
        );
        out.stored += r?.stored ?? 0;
        out.unknown.push(...(r?.unknown ?? []));
      }
      return out;
    },
    /**
     * Owner (seller) records of a catalog (MK-106): status, rating and attributes. A paused or
     * suspended owner's items stay in the catalog and are left out of every recommend answer from the
     * next call; `active` serves them again. Rules read the record as `owner.status`, `ownerRating` and
     * `owner.<attribute>`.
     */
    owners: {
      /**
       * Upserts owner records in chunks of 1000. A field you leave out is kept; `rating: null` clears
       * the rating; `attributes` merge by key and a key sent as `null` is removed.
       */
      put: async (
        owners: readonly CatalogOwnerInput[],
        o: { catalog?: string } = {},
      ): Promise<{ catalog: string; owners: number }> => {
        const catalog = o.catalog ?? "default";
        if (this.#c.o.disabled || owners.length === 0) return { catalog, owners: 0 };
        const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
        let n = 0;
        for (let i = 0; i < owners.length; i += 1000) {
          const r = await this.#c.send<{ owners?: number }>(
            "PUT",
            `${base}/api/v1/catalogs/owners`,
            { catalog, owners: owners.slice(i, i + 1000) },
            uuid(),
          );
          n += r?.owners ?? 0;
        }
        return { catalog, owners: n };
      },
      /** A page of owner records by id; pass `nextCursor` as `cursor` for the next page. */
      list: (
        o: { catalog?: string; status?: CatalogOwnerStatus; cursor?: string; limit?: number } = {},
      ): Promise<{ owners: CatalogOwner[]; nextCursor: string | null }> => {
        const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
        const q = new URLSearchParams({ catalog: o.catalog ?? "default" });
        if (o.status) q.set("status", o.status);
        if (o.cursor) q.set("cursor", o.cursor);
        if (o.limit) q.set("limit", String(o.limit));
        return this.#c.send("GET", `${base}/api/v1/catalogs/owners?${q}`);
      },
      /** Deletes one owner record; the owner's items are untouched and served again (404 when there is none). */
      delete: (
        id: string,
        o: { catalog?: string } = {},
      ): Promise<{ catalog: string; id: string; deleted: boolean }> => {
        const base = (this.#c.o.managementUrl ?? "https://app.bivrotha.com").replace(/\/+$/, "");
        const q = new URLSearchParams({ catalog: o.catalog ?? "default", id });
        return this.#c.send("DELETE", `${base}/api/v1/catalogs/owners?${q}`, undefined, uuid());
      },
    },
  };

  /**
   * Every rule and reason code the edge returns, as data (EV-35): where each comes from, whether a
   * retry can help, what to do and one sentence of advice. `code` returns the one entry it resolves
   * to, composite forms included (`bot:ua:curl/` finds `bot:ua:<token>`); an unknown code rejects
   * with a 404 `not_found`. Needs no key. Treat a code that is not in the list as action `none`.
   */
  readonly rules = (code?: string): Promise<Rules> =>
    this.#c.send("GET", code ? `${ROUTES.rules}?code=${encodeURIComponent(code)}` : ROUTES.rules);

  /**
   * The test lane (DX-93): events sent in test mode run through the real pipeline under reserved ids
   * (`bvtest:<propertyId>:<id>`) and never touch live data. `clear()` deletes everything the lane
   * holds for the property (profiles, events, audience memberships, journey instances); it also
   * empties itself after 7 days. Needs a server credential with the full scope.
   */
  readonly testData = {
    clear: (): Promise<TestDataCleared> => this.#c.send<TestDataCleared>("DELETE", "/v1/test-data"),
  };

  readonly events = {
    /**
     * An event's fate: accepted, quarantined with a reason, or dropped for consent (EDGE-7). With
     * `waitMs` (100 to 10000) the call holds until the event leaves `queued` or the time is up.
     */
    get: (
      eventId: string,
      opts: { waitMs?: number } = {},
    ): Promise<{ event: EventFate; clientId?: string; requestId?: string }> =>
      this.#c.send(
        "GET",
        ROUTES.eventFate.replace("{id}", encodeURIComponent(eventId)) +
          (opts.waitMs ? `?waitMs=${opts.waitMs}` : ""),
        undefined,
        undefined,
        opts.waitMs ?? 0,
      ),
    /**
     * Deletes one stored event of the property and what was built from it (EV-103; needs the key
     * scope `events:correct`, `full` covers it). An id the property does not have answers
     * `matched: 0, deleted: 0`. `dryRun` only counts.
     */
    delete: (eventId: string, opts: { dryRun?: boolean } = {}): Promise<EventsDeleted> =>
      this.#c.send(
        "DELETE",
        ROUTES.eventDelete.replace("{id}", encodeURIComponent(eventId)) +
          (opts.dryRun ? "?dryRun=1" : ""),
      ),
    /**
     * Deletes up to 1,000 events by id, or every event of the property that carries an order id
     * (EV-103; scope `events:correct`). More than 10,000 matches reject with 413 `too_many_events`
     * and delete nothing.
     */
    deleteMany: (
      sel: { eventIds: string[]; dryRun?: boolean } | { orderId: string; dryRun?: boolean },
    ): Promise<EventsDeleted> => this.#c.send("POST", ROUTES.eventsDeleteMany, sel),
    /**
     * Keeps a stored event out of aggregates after the fact (MK-104), or puts it back with an empty
     * list. The list replaces the earlier one. Popularity stops counting the event at once; counters
     * are rebuilt; lookalike outcomes and predictions follow at their next nightly run.
     */
    exclude: (eventId: string, excludeFrom: ExcludeFrom[]): Promise<EventExcluded> =>
      this.#c.send("PATCH", ROUTES.eventFate.replace("{id}", encodeURIComponent(eventId)), {
        excludeFrom,
      }),
    /**
     * Events of the property in any lane, newest first (P0-3, EV-31): for checking that events arrive
     * when you no longer have their ids. Filter by status, subject, eventName, reason prefix, source
     * and time; pass `nextCursor` back as `cursor` for the next page.
     */
    list: (
      opts: EventListOptions = {},
    ): Promise<{ events: EventFate[]; nextCursor: string | null; requestId?: string }> =>
      this.#c.send("GET", `${ROUTES.events}?${eventListQuery(opts)}`),
    /**
     * Asks the edge what it would do with one event, and stores nothing (?dryRun=1, EV-24): the
     * receipt's `consent` says which purposes survive (or why the event would be dropped), and
     * `identity` whether it would create, link or merge profiles. Use it to check whether an identify
     * would merge two people before you ship it. Both are predictions at that instant. Resolves null
     * when the purpose is not consented or the client is disabled.
     */
    dryRun: async (
      event: string,
      props: Props = {},
      who: Subject = {},
      opts?: Purpose | SendOptions,
    ): Promise<Receipt | null> => {
      const o = this.#opts(opts);
      if (!this.allowed(o.purpose) || this.#c.o.disabled) return null;
      const e = this.#prepare(this.#envelope(event, props, who, o));
      if (!e) return null;
      const r = await this.#c.send<Receipts>("POST", `${ROUTES.events}?dryRun=1`, e, e.eventId);
      return r.events[0] ?? null;
    },
    /**
     * How many events the edge accepted in a window, by status and by hour or day (OP-66): compare
     * with what you sent to find a gap after an incident. The window is at most 31 days.
     */
    counts: (opts: EventCountsOptions = {}): Promise<EventCounts> => {
      const q = eventCountsQuery(opts).toString();
      return this.#c.send("GET", `${ROUTES.events}/counts${q ? `?${q}` : ""}`);
    },
    /**
     * Corrects one stored event in place under the same id (EV-101): send the whole corrected event.
     * The edge takes the stored event away and stores this one, so counters, audiences and rollups
     * behave as if it had arrived first; refunds stay attached. Needs a server key with the
     * `events:correct` scope (a public key is refused with ServerOnlyError). The receipt's status is
     * `replaced`. Sending the same correction again changes nothing. Resolves null when the purpose
     * is not consented or the client is disabled.
     */
    replace: async (
      eventId: string,
      event: string,
      props: Props = {},
      who: Subject = {},
      opts?: Purpose | SendOptions,
    ): Promise<Receipt | null> => {
      if (!eventId)
        throw new BivrothaError(
          0,
          "replace needs the eventId of the stored event",
          "invalid_event",
          [{ path: "eventId", rule: "required" }],
        );
      const o = this.#opts(opts);
      if (!this.allowed(o.purpose) || this.#c.o.disabled) return null;
      const e = this.#prepare(this.#envelope(event, props, who, { ...o, eventId }));
      if (!e) return null;
      const r = await this.#c.send<Receipts>("POST", `${ROUTES.events}?replace=1`, e, e.eventId);
      return r.events[0] ?? null;
    },
    /**
     * Takes one event your property sent out of every report (MK-68): `DELETE /v1/events/{id}`.
     * The money it carried leaves revenue, lifetime value and attribution, and the person's counters
     * and audiences are rebuilt. `replacedBy` names the event that takes its place and `reason` is
     * kept on the deletion record (200 characters). The answer is idempotent: a retracted id answers
     * `retracted` again, an id that was never stored answers `retracted: false` with its status, and
     * an event the engine has not stored yet is a 409 `event_pending` (retry after `Retry-After`).
     * A retracted id stays dead: sending it again answers `retracted`. Needs a server key.
     */
    retract: (eventId: string, opts: RetractOptions = {}): Promise<RetractResult> => {
      if (!eventId)
        throw new BivrothaError(0, "retract needs the id of the event", "invalid_event", [
          { path: "eventId", rule: "required" },
        ]);
      const q = new URLSearchParams();
      if (opts.replacedBy) q.set("replacedBy", opts.replacedBy);
      if (opts.reason) q.set("reason", opts.reason);
      const qs = q.toString();
      return this.#c.send<RetractResult>(
        "DELETE",
        `${ROUTES.events}/${encodeURIComponent(eventId)}${qs ? `?${qs}` : ""}`,
      );
    },
    /**
     * Retracts up to 100 events in one call (`POST /v1/events/retract`); each id has its own result
     * and one failing id does not stop the others. Longer lists are sent in chunks of 100.
     */
    retractMany: async (
      ids: string[],
      opts: { reason?: string } = {},
    ): Promise<{ results: RetractResult[] }> => {
      const out: { results: RetractResult[] } = { results: [] };
      for (let i = 0; i < ids.length; i += 100) {
        const r = await this.#c.send<{ results: RetractResult[] }>(
          "POST",
          `${ROUTES.events}/retract`,
          {
            ids: ids.slice(i, i + 100),
            ...(opts.reason ? { reason: opts.reason } : {}),
          },
        );
        out.results.push(...r.results);
      }
      return out;
    },
    /** Every event the filters match, newest first, following `nextCursor` page by page. */
    iterate: (opts: Omit<EventListOptions, "cursor"> = {}): AsyncGenerator<EventFate> =>
      this.#iterateEvents(opts),
    /**
     * The fates of many ids in one call (EV-34): up to 1000 ids per call, one rate-limit unit. Longer
     * lists are sent in chunks of 1000 and the answers joined.
     */
    fates: async (ids: string[]): Promise<EventFates> => {
      const out: EventFates = { events: [], unknown: [], clientIds: {} };
      for (let i = 0; i < ids.length; i += 1000) {
        const r = await this.#c.send<EventFates>("POST", ROUTES.eventFates, {
          ids: ids.slice(i, i + 1000),
        });
        out.events.push(...r.events);
        out.unknown.push(...r.unknown);
        Object.assign(out.clientIds, r.clientIds);
        if (r.requestId) out.requestId = r.requestId;
      }
      return out;
    },
  };

  /**
   * The edge side of an upload import run (EV-96; a server key). Start the run with the management
   * call `admin.api.imports.create({ upload: true, ... })`, send its file in chunks, then close it.
   */
  readonly imports = {
    /**
     * Sends one chunk (up to 1,000 rows or 5 MiB) of the file as text: `format` says whether it is
     * NDJSON or CSV (the run's own format). `offset` is the row the chunk starts at (default 0): rows
     * the run already handled are skipped, so a chunk sent again is harmless; an offset past the run's
     * cursor is a 409 `offset_gap`. Answers the counts and the new `cursorRow`.
     */
    sendRows: (
      id: string,
      rows: string,
      o: { offset?: number; format?: "ndjson" | "csv" } = {},
    ): Promise<ImportRowsAnswer> =>
      this.#c.send(
        "POST",
        `/v1/imports/${encodeURIComponent(id)}/rows?${new URLSearchParams({ offset: String(o.offset ?? 0) })}`,
        new RawBody(rows, o.format === "csv" ? "text/csv" : "application/x-ndjson"),
      ),
    /** Closes the run once every chunk is sent. */
    complete: (id: string): Promise<ImportCompleteAnswer> =>
      this.#c.send("POST", `/v1/imports/${encodeURIComponent(id)}/complete`),
  };

  /**
   * Refunds of the property's purchases (EV-103; scope `events:correct` to create and delete, a
   * read scope to list). The service that learns an order changed needs no management token.
   */
  readonly refunds = {
    /**
     * Refunds a purchase named by `eventId` or `orderId`, in full (no `amount`) or in part. Never
     * more than is left (422 `refund_exceeds_revenue`). With `refundId` the call is once-only.
     */
    create: (refund: RefundRequest): Promise<Refund> =>
      this.#c.send("POST", ROUTES.refunds, refund),
    /** The refunds of a purchase (`eventId`) or an order (`orderId`), newest first. */
    list: (q: { eventId: string } | { orderId: string }): Promise<{ items: Refund[] }> =>
      this.#c.send(
        "GET",
        `${ROUTES.refunds}?${new URLSearchParams(q as Record<string, string>).toString()}`,
      ),
    /** Removes a refund made by mistake; the purchase counts as before. */
    delete: (id: string): Promise<{ deleted: boolean; refund: Refund }> =>
      this.#c.send("DELETE", ROUTES.refund.replace("{id}", encodeURIComponent(id))),
  };

  async *#iterateEvents(opts: Omit<EventListOptions, "cursor">): AsyncGenerator<EventFate> {
    let cursor: string | undefined;
    do {
      const page = await this.events.list({ ...opts, ...(cursor ? { cursor } : {}) });
      yield* page.events;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }

  /**
   * What the edge itself knows about this key (OP-71, GET /v1/whoami): its id, scopes, property,
   * environment, test mode, the plan and which meters are blocked, and the edge's clock. A revoked
   * key rejects with a 401, so this is the cheapest way to check a deploy's credentials. It meters
   * nothing and answers while the org is over a quota. Read GET /api/v1/billing for usage numbers.
   */
  whoami(): Promise<Whoami> {
    return this.#c.send("GET", ROUTES.whoami);
  }

  /**
   * Mints a visitor token for one anonymous id (PRO-6). Hand it to the page (the browser SDK's
   * `visitorToken` option) so the browser can read and change only that visitor's profile.
   */
  visitorToken(
    subject: string,
    opts: { ttlSeconds?: number } = {},
  ): Promise<{ token: string; header: string; issuedAt: string; expiresAt: string }> {
    return this.#c.send("POST", ROUTES.visitorTokens, { subject, ...opts }, uuid());
  }

  /** Group-bound read tokens (MK-8): `groupTokens.mint({ group, scopes, ttlSeconds })`. */
  readonly groupTokens = {
    mint: (o: { group: string; scopes: GroupTokenScope[]; ttlSeconds?: number }) =>
      this.mintGroupToken(
        o.group,
        o.scopes,
        o.ttlSeconds === undefined ? {} : { ttlSeconds: o.ttlSeconds },
      ),
  };

  /**
   * Mints a read token bound to one group (MK-8), for a seller's page or app. Server credentials
   * only; the organisation must have group tokens on (`group_tokens_disabled` otherwise). `ttlSeconds`
   * is 60 to the organisation's ceiling (default 900). A token cannot be revoked alone: the
   * organisation revokes all at once in its policy (`revokedBefore`).
   */
  mintGroupToken(
    group: string,
    scopes: GroupTokenScope[],
    opts: { ttlSeconds?: number } = {},
  ): Promise<{ token: string; group: string; scopes: GroupTokenScope[]; expiresAt: string }> {
    return this.#c.send("POST", "/v1/group-tokens", { group, scopes, ...opts }, uuid());
  }

  /**
   * One person's relationship with one group (MK-7), built only from events that name the group.
   * A person without the read's `purpose` (default analytics) answers `known: true` with
   * `access.allowed: false`; a person with no events at the group answers `known: false`.
   */
  groupSubject(
    group: string,
    subject: string,
    opts: { purpose?: string } = {},
  ): Promise<GroupSubject> {
    const q = opts.purpose ? `?purpose=${encodeURIComponent(opts.purpose)}` : "";
    return this.#c.send(
      "GET",
      `/v1/groups/${encodeURIComponent(group)}/subjects/${encodeURIComponent(subject)}${q}`,
    );
  }

  /** The same for 1 to 100 people, answered in request order (101 is a 400 `too_many_subjects`). */
  async groupSubjects(
    group: string,
    subjects: string[],
    opts: { purpose?: string } = {},
  ): Promise<GroupSubject[]> {
    if (subjects.length < 1 || subjects.length > 100)
      throw new RangeError("groupSubjects takes 1 to 100 subjects");
    const r = await this.#c.send<{ results: GroupSubject[] }>(
      "POST",
      `/v1/groups/${encodeURIComponent(group)}/subjects/lookup`,
      { subjects, ...opts },
    );
    return r.results;
  }

  /**
   * Merges the traits a group keeps about a person (MK-7); `null` deletes a key. At most 16 KiB per
   * pair. They are personal data: exported and erased with the person.
   */
  setGroupSubjectTraits(
    group: string,
    subject: string,
    traits: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.#c.send(
      "PUT",
      `/v1/groups/${encodeURIComponent(group)}/subjects/${encodeURIComponent(subject)}`,
      { traits },
    );
  }

  /**
   * Everything held about one group as the lines of its export file (MK-13): `{manifest}`, then
   * `{table,row}` per row, then `{done:true,counts,sha256}`. `subject` limits it to one person in
   * the group. Streams, so a large store is not held in memory. A stream that ends without the
   * `done` line throws (the file was cut short). Server credentials only. Erase the group's data
   * with a `POST /dsr` of `kind: delete` and a `group` (management API).
   */
  async *exportGroup(
    group: string,
    opts: { subject?: string; signal?: AbortSignal } = {},
  ): AsyncGenerator<GroupExportLine> {
    const q = opts.subject ? `?subject=${encodeURIComponent(opts.subject)}` : "";
    const res = await this.#c.raw(
      "GET",
      `/v1/groups/${encodeURIComponent(group)}/export${q}`,
      undefined,
      undefined,
      opts.signal,
      true,
    );
    if (!res.body) throw new BivrothaError(0, "group export: empty body", "network_error");
    const dec = new TextDecoder();
    const reader = res.body.getReader();
    let rest = "";
    let done = false;
    const lines = function* (text: string): Generator<GroupExportLine> {
      for (const l of text.split("\n")) if (l.trim()) yield JSON.parse(l) as GroupExportLine;
    };
    for (;;) {
      const { done: end, value } = await reader.read();
      rest += end ? dec.decode() : dec.decode(value, { stream: true });
      const cut = end ? rest.length : rest.lastIndexOf("\n") + 1;
      const whole = rest.slice(0, cut);
      rest = rest.slice(cut);
      for (const line of lines(whole)) {
        if ("done" in line) done = true;
        yield line;
      }
      if (end) break;
    }
    if (!done)
      throw new BivrothaError(0, "group export ended without its done line", "network_error");
  }

  /** Deletes every trait a group keeps about a person. */
  deleteGroupSubjectTraits(group: string, subject: string): Promise<unknown> {
    return this.#c.send(
      "DELETE",
      `/v1/groups/${encodeURIComponent(group)}/subjects/${encodeURIComponent(subject)}`,
    );
  }

  /**
   * Revokes every visitor token issued so far for one anonymous id (CS-79): they are refused with
   * `visitor_token_revoked`, and tokens minted afterwards work. Erasing a person and withdrawing
   * every purpose do this on their own; use it for a sign-out or a suspected leak. Idempotent.
   */
  revokeVisitorTokens(subject: string): Promise<{ subject: string; revokedAt: string }> {
    return this.#c.send("DELETE", `${ROUTES.visitorTokens}?subject=${encodeURIComponent(subject)}`);
  }

  /**
   * A flag's variant for a subject, evaluated locally from the cached ruleset (no request per call).
   * Fails closed to `fallback` without the personalization purpose. Logs `$exposure` once per flag,
   * variant and bucket id; pass `{ exposure: false }` to read without it and call `flagExposed()`
   * where the variant is shown.
   */
  async flag<K extends FlagKey>(
    key: K,
    subject: string | undefined,
    opts: FlagOpts & { fallback?: FlagVariant<K> } = {},
  ): Promise<FlagVariant<K>> {
    return (await this.flagDecision(key, subject, opts)).variant as FlagVariant<K>;
  }

  /**
   * Typed flag value (FLG-5): `fallback` without consent, for an unknown flag, or on a type
   * mismatch. With `Register["flags"]` the key is checked and the value type comes from the flag.
   */
  flagValue<K extends DeclaredFlagKey>(
    key: K,
    subject: string | undefined,
    fallback: FlagValue<K>,
    opts?: FlagOpts,
  ): Promise<FlagValue<K>>;
  flagValue<T>(
    key: UndeclaredFlagKey,
    subject: string | undefined,
    fallback: T,
    opts?: FlagOpts,
  ): Promise<T>;
  async flagValue<T>(
    key: string,
    subject: string | undefined,
    fallback: T,
    opts: FlagOpts = {},
  ): Promise<T> {
    const d = await this.flagDecision(key, subject, opts);
    const v = d.reason === "evaluated" || d.reason === "default" ? d.value : undefined;
    if (v === undefined || v === null) return fallback;
    const same =
      fallback === null || fallback === undefined
        ? true
        : Array.isArray(fallback)
          ? Array.isArray(v)
          : typeof v === typeof fallback;
    return same ? (v as T) : fallback;
  }

  async flagDecision(
    key: string,
    subject: string | undefined,
    opts: FlagOpts & { fallback?: string } = {},
  ): Promise<Decision> {
    if (opts.consent) {
      const { consent, ...rest } = opts;
      return this.withConsent(consent).flagDecision(key, subject, rest);
    }
    const fallback = opts.fallback ?? "control";
    const miss = (reason: NonNullable<Decision["reason"]>): Decision => ({
      key,
      variant: fallback,
      exposure: false,
      reason,
    });
    if (this.#c.o.disabled) return miss("disabled");
    const granted = this.allowed("personalization");
    let flags: Record<string, Flag>;
    try {
      flags = await this.#c.flags.get();
    } catch (e) {
      // the document is configuration: without the purpose a failed read is just "no consent"
      if (!granted) return miss("no_consent");
      this.#c.report(e, { op: "flags" });
      return miss("unknown_flag");
    }
    return this.#decide(flags, granted, key, subject, opts, miss);
  }

  /**
   * Same decision as `flagDecision`, read from the ruleset already in memory: no await, no request.
   * `fallback` (default `"control"`) until the first load has finished (`await flagsReady()`), and
   * without the personalization purpose. Queues `$exposure` exactly as `flagDecision` does.
   */
  flagSync<K extends FlagKey>(
    key: K,
    subject: string | undefined,
    opts: FlagOpts & { fallback?: FlagVariant<K> } = {},
  ): FlagVariant<K> {
    if (opts.consent) {
      const { consent, ...rest } = opts;
      return this.withConsent(consent).flagSync(key, subject, rest);
    }
    const fallback = opts.fallback ?? "control";
    const miss = (reason: NonNullable<Decision["reason"]>): Decision => ({
      key,
      variant: fallback,
      exposure: false,
      reason,
    });
    if (this.#c.o.disabled) return fallback as FlagVariant<K>;
    const granted = this.allowed("personalization");
    const flags = this.#c.flags.peek();
    if (!flags) return fallback as FlagVariant<K>;
    return this.#decide(flags, granted, key, subject, opts, miss).variant as FlagVariant<K>;
  }

  /** Resolves when the ruleset is in memory, so `flagSync` can answer. Never rejects. */
  async flagsReady(): Promise<void> {
    try {
      await this.#c.flags.get();
    } catch (e) {
      this.#c.report(e, { op: "flags" });
    }
  }

  /**
   * The ruleset as the `GET /v1/flags` body, to hand to a browser or app as `bootstrap.flags`
   * (`@bivrotha/next/server` `serverBootstrap()` builds on it).
   */
  async flagsDocument(): Promise<FlagsDocument> {
    const flags = await this.#c.flags.get();
    return { flags: Object.values(flags) };
  }

  #decide(
    flags: Record<string, Flag>,
    granted: boolean,
    key: string,
    subject: string | undefined,
    opts: FlagOpts,
    miss: (reason: NonNullable<Decision["reason"]>) => Decision,
  ): Decision {
    const f = flags[key];
    // A `necessary` flag is operational: served without the personalization purpose (AJ-67).
    if (!granted && f?.purpose !== "necessary") return miss("no_consent");
    if (!f) return miss("unknown_flag");
    // `bucketId` overrides the id the flag is hashed on; a necessary flag may have none, and then
    // only its fixed-variant rules and the kill switch decide.
    const who = opts.bucketId ?? subject;
    const out = evaluateWith(
      f,
      {
        subject: who,
        personalization: granted,
        segments: opts.segments,
        traits: opts.traits,
        preferences: opts.preferences,
        bucket_id: opts.bucketId ?? opts.firstSeenId,
        now: Date.now(),
      },
      flags, // prerequisites name other flags of the document (AJ-74)
    );
    const d: Decision = { ...out, key, reason: out.exposure ? "evaluated" : "default" };
    if (!(opts as { [UNCOUNTED]?: boolean })[UNCOUNTED]) this.#c.usage?.count(key, out.variant);
    if (opts.exposure !== false) this.#sendExposure(f, d, who, opts);
    return d;
  }

  /**
   * Records the exposure of `key` for `subject` now (AJ-71): the person has just been shown the
   * variant. Pair it with `flag(key, subject, { exposure: false })` or `flags(subject)` read
   * earlier. Re-evaluates locally and, when the decision is a random assignment, queues one
   * `$exposure` with the same once-per-flag-variant-and-bucket-id rule and consent checks as
   * `flag()`. Resolves true when an event was queued now.
   */
  async flagExposed(
    key: string,
    subject: string | undefined,
    opts: FlagOpts = {},
  ): Promise<boolean> {
    // the decision was counted when the variant was read: showing it is not a second evaluation
    const d = await this.flagDecision(key, subject, {
      ...opts,
      exposure: false,
      [UNCOUNTED]: true,
    } as FlagOpts);
    let f: Flag | undefined;
    try {
      f = (await this.#c.flags.get())[key];
    } catch {
      return false; // flagDecision already reported it
    }
    return f ? this.#sendExposure(f, d, opts.bucketId ?? subject, opts) : false;
  }

  /** Queues the `$exposure` of a random assignment once per bucket id; true when queued. */
  #sendExposure(f: Flag, d: Decision, who: string | undefined, opts: FlagOpts): boolean {
    if (!d.exposure || !who || !this.allowed("analytics")) return false;
    const by = f.bucket_by ?? "subject";
    const bucketId = by === "subject" ? who : opts.bucketId || opts.firstSeenId || who;
    if (!this.#c.firstExposure(f.key, bucketId, d.variant)) return false;
    const e = this.#prepare(
      this.#envelope(
        "$exposure",
        {
          flag: f.key,
          variant: d.variant,
          ...(d.rule_id !== undefined && { rule_id: d.rule_id }),
          ...(by.startsWith("group:") && { group_kind: by.slice(6), group_id: bucketId }),
        },
        { anonymousId: who },
        {},
      ),
    );
    if (!e) return false;
    this.#c.enqueue(e);
    return true;
  }

  /**
   * Every flag's variant for a subject. Records no exposures, since nothing was shown yet (AJ-71);
   * call `flagExposed(key, subject)` as each variant is rendered, or pass `{ exposure: true }` to
   * queue them all now (the behaviour before).
   */
  async flags(subject: string | undefined, opts: FlagOpts = {}): Promise<Record<string, string>> {
    if (opts.consent) {
      const { consent, ...rest } = opts;
      return this.withConsent(consent).flags(subject, rest);
    }
    if (this.#c.o.disabled) return {};
    const granted = this.allowed("personalization");
    let all: Record<string, Flag>;
    try {
      all = await this.#c.flags.get();
    } catch (e) {
      if (granted) this.#c.report(e, { op: "flags" });
      return {};
    }
    const out: Record<string, string> = {};
    const each = { ...opts, exposure: opts.exposure ?? false };
    for (const [k, f] of Object.entries(all)) {
      // without the purpose only the operational flags are served
      if (granted || f.purpose === "necessary")
        out[k] = (await this.flagDecision(k, subject, each)).variant;
    }
    return out;
  }

  /** Events waiting in the queue. */
  get pending(): number {
    return this.#c.pending;
  }

  /**
   * The 421 wrong_region that stopped this client (CS-56), or undefined. Once set, nothing is
   * queued or sent and every edge call throws this error; build a client with `region` set to
   * `halted.region`.
   */
  get halted(): WrongRegionError | undefined {
    return this.#c.halted;
  }

  /** Sends everything queued. Await it before a serverless handler returns. Never rejects. */
  flush(): Promise<void> {
    return this.#c.flush();
  }

  /** Flushes, stops timers and the flag stream. Call on SIGTERM. */
  shutdown(): Promise<void> {
    return this.#c.shutdown();
  }
}

/** Targeting input of a flag decision. */
export interface FlagOpts {
  /**
   * Queue the `$exposure` event of a random assignment (default true; false for `flags(subject)`).
   * `false` reads the decision without recording that the person saw it; call `flagExposed` where
   * the variant is shown.
   */
  exposure?: boolean;
  /**
   * This visitor's granted purposes, for this call: the same as `withConsent(consent)` first.
   * Flags need `personalization`; without it (and without `consent` on the client) the fallback is
   * returned.
   */
  consent?: readonly Purpose[];
  segments?: string[];
  /** Profile traits for `trait.<name>` conditions. */
  traits?: Record<string, unknown>;
  /** Stated preferences for `preference.<key>` conditions (AJ-69). */
  preferences?: Record<string, unknown>;
  /**
   * The id to bucket on, instead of `subject` (AJ-67). A flag marked `necessary` is served without
   * the personalization purpose; with no id at all only its fixed-variant rules and the kill
   * switch decide.
   */
  bucketId?: string;
  /** The person's first seen id (AJ-68): what `bucket_by: first_seen_id` flags hash on. */
  firstSeenId?: string;
}

export interface LookupResult {
  profiles: (ProfileDocument | { subject: string; error: string; message: string })[];
  consistent?: boolean;
  consistency?: { afterEvent: string; status: string; waitedMs: number };
}

/** The sections a batch of 1,000 may select (data/profile-batch.json narrowSections, with the singular spellings). */
const NARROW_SECTIONS = new Set([
  "segments",
  "segment",
  "audiences",
  "audience",
  "predictions",
  "prediction",
  "computed",
  "preferences",
  "preference",
  "consent",
  "state",
]);

export interface ProfileOptions extends SectionOptions {
  /** `personalization` (default), `analytics`, ... or the `PURPOSE_*` form. */
  purpose?: Purpose;
  /** Sections to return, e.g. `["interests", "segments"]`. */
  include?: string[];
  /** Globs over `<section>.<key>`, e.g. `["interest.fashion/*", "trait.plan"]`. */
  keys?: string[];
  /**
   * Attach the events behind each interest and the definition behind each segment. `"display"`
   * returns one sentence per value (`reasonText`, `reasonCode`) instead, safe to show to the person (MK-98).
   */
  explain?: boolean | "display";
  /** With `explain: "display"`: the language of `reasonText` (BCP 47; en, es, fr, de, it, pt, nl, ja; default en). */
  locale?: string;
  /** With `explain: true`: also `reasonText` and `reasonKind` on each explained value, in this locale (PF-103). */
  explainLocale?: string;
  /**
   * With the interests section: drop network interests whose newest signal is older than this bucket (PF-36).
   * @since unreleased
   */
  networkRecency?: "7d" | "30d" | "90d";
  /**
   * Read one installed set of computed traits (MK-92), for example `"listing_priors"`: the `computed`
   * section and only the traits named `<set>_*`.
   * @since unreleased
   */
  set?: string;
  /** An event id: wait (up to `waitMs`) until it is processed before the document is built (PF-7). */
  afterEvent?: string;
  /** With `afterEvent`: the longest wait in ms (default 500, at most 2000). */
  waitMs?: number;
}

/** One stated or inferred preference (generated from the edge OpenAPI). */
export type { Preference, ProfileWhyNot, WhyNotReason } from "./edge-types.gen.js";

/** The group's own profile (MK-4): what the group is, as opposed to the roll-up of its members. */
export interface GroupOwnProfile {
  /** Computed traits of the group's kind (`unit: "group"`), by name. */
  computed: Record<string, unknown>;
  audiences: { id: string; name: string }[];
  predictions: { model: string; score: number }[];
  interests: { node: string; score: number }[];
  /** PF-25: the events that name the group: how many in all and when the last one came. */
  activity?: { eventsTotal: number; lastSeen: string | null };
}

export interface GroupMember {
  subject: string;
  role?: string;
}

/** The sections of a group read (`include`); without it every section is answered. */
export type GroupSection =
  | "traits"
  | "aspects"
  | "members"
  | "rollup"
  | "attributed"
  | "profile"
  // PF-25: parts of the group's own profile, each as a top-level member of the answer
  | "computed"
  | "interests"
  | "audiences"
  | "predictions"
  | "activity"
  | "traitMeta";

export interface GroupsBatchResult {
  results: {
    index: number;
    groupId: string;
    status: "ok" | "error";
    skipped?: string[];
    warnings?: GroupWriteWarning[];
    error?: { code: string; message: string; fields?: Record<string, unknown>[] };
  }[];
  counts: { ok: number; error: number };
}

export interface GroupTraitHistory {
  groupId: string;
  history: {
    key: string;
    value: unknown;
    unset: boolean;
    observedAt: string;
    source: string;
    writtenAt: string;
  }[];
  nextCursor: string | null;
}

/** A trait of a group that was stored but not as sent (`aspect_person_only`, or the rule of a changed value). */
export interface GroupWriteWarning {
  path: string;
  rule: string;
}

/** One aspect trait of a group, read for the call's purpose. */
export interface GroupAspectValue {
  value: unknown;
  source: "stated" | "observed" | "derived" | "implied";
  observedAt: string;
  confidence: number;
}

/** GET /v1/groups/{group}: the sections `include` selected, plus `memberCount` and the roll-up's age. */
export type GroupRead = Record<string, unknown> & {
  groupId: string;
  known: boolean;
  memberCount: number;
  /** Aspect traits shown for the purpose, by aspect key; withheld ones are counted in `withheldTraits`. */
  aspects?: Record<string, GroupAspectValue>;
  withheldTraits?: number;
  rollupStatus?: "fresh" | "stale" | "pending";
  /** When the roll-up's data was read; null while `rollupStatus` is `pending`. */
  rollupAsOf?: string | null;
  /** The group above this one (EV-93), null when it has none. */
  parent?: string | null;
  /** The groups above it, nearest first. */
  ancestors?: string[];
  /** How many groups name this one as their parent. */
  children?: number;
  /** `self`, or `descendants` when the roll-up also read the groups below (EV-93). */
  rollupScope?: "self" | "descendants";
  /** How many groups the roll-up read, this one included. */
  groupsIncluded?: number;
  nextCursor?: string | null;
  profile?: GroupOwnProfile | null;
  /** PF-25, with `include=computed`: the group's own computed traits (`unit: "group"`), by name. */
  computed?: Record<string, unknown>;
  /** PF-25, with `include=interests`: from the events that name the group, not its members'. */
  interests?: { node: string; score: number }[];
  /** PF-25, with `include=audiences`: the audiences of groups it is in. */
  audiences?: { id: string; name: string }[];
  /** PF-25, with `include=predictions`: the scores of models with `unit: "group"`. */
  predictions?: { model: string; score: number }[];
  /** PF-25, with `include=activity`: the events that name the group, counted over 7 and 30 days. */
  activity?: {
    eventsTotal: number;
    events7d: number;
    events30d: number;
    lastSeen: string | null;
  };
  /** Only when the id asked for is one the group was renamed from (EV-94): that id. */
  rekeyedFrom?: string;
  /** With `include: ["traitMeta"]`: when each trait was observed and who wrote it. */
  traitMeta?: Record<string, { observedAt: string; source: string }>;
};

interface ChangeBase {
  /** The change id; ids only grow. */
  id: number;
  subject: string;
  at: string;
}

/** What a preference change carries (PF-81): the same object in the feed, the stream and webhooks. */
export interface PreferenceChange {
  key: string;
  /** The value before; null when there was none. */
  before: unknown;
  /** The value after; null when the key was cleared. */
  after: unknown;
  source: "stated" | "inferred" | "network";
  /**
   * Who or what made the change: `member:<user id>` (management API, dashboard), `visitor` (a
   * browser with a public key), `server` (a secret with no actor), the actor a server passed,
   * `subject:portal` (the hosted preference centre), or the actor of an imported row.
   */
  actor: string;
  /** Only for a backdated write: the original time of the value. */
  setAt?: string;
  /** @deprecated BV-DEP-0012: use after */
  value?: unknown;
}

/**
 * What a consent change carries (CS-22): the purposes a person held before and after, written in
 * the transaction that records the change. `consent_revoked` webhooks carry the same object.
 */
export interface ConsentChange {
  /**
   * `set`: a change that grants something; `revoke`: one that only denies; `erase`: the subject was
   * erased; `verified`: the receipt's signature checked out (destinations deliver from here);
   * `verification_failed`: it did not and the receipt was revoked.
   */
  reason: "set" | "revoke" | "erase" | "verified" | "verification_failed";
  /** Purposes held before and after the change. */
  before: string[];
  after: string[];
  beforeScopes: string[];
  afterScopes: string[];
  /** Purposes newly held and purposes no longer held. */
  granted: string[];
  withdrawn: string[];
  /** `api`, `api_signed`, `api_revoke`, `webhook`, the adapter's name, ... */
  source: string;
  receiptId: string | null;
  cmpReceiptId: string | null;
  noticeVersion: string;
  propertyId: string | null;
  /** The consent ledger's change id. */
  changeId: string;
  verified: boolean;
}

/**
 * Why an audience membership changed (`cause` of audience_entered / audience_exited).
 *
 * @since unreleased
 */
export type MembershipCause =
  | "event"
  | "sweep"
  | "scores"
  | "preferences"
  | "manual"
  | "definition_change"
  | "merge"
  | "consent_withdrawn"
  | "events_deleted"
  | "expired"
  | "backfill"
  | "audience_deleted";

/**
 * The event behind a membership change, as the webhook carries it when the audience asks for it.
 *
 * @since unreleased
 */
export interface MembershipEvent {
  id: string;
  name: string;
  occurred_at: string;
  property_id: string | null;
  /** The event's attributes. Left out when over 8 KB; `attributes_truncated` is then true. */
  attributes?: Record<string, unknown>;
  attributes_truncated?: boolean;
}

/**
 * The body of an audience_entered / audience_exited webhook. `event` is present when an event
 * caused the change and the audience's `webhook.event` is not false; `profile.traits` holds the
 * trait paths the audience's `webhook.traits` names.
 *
 * @since unreleased
 */
export interface AudienceMembershipEvent {
  audience_id: string;
  audience_name?: string;
  /** Deprecated copy of audience_id. */
  segment_id: string;
  profile_id: string | null;
  subject_ref: string | null;
  at: string;
  seq?: number;
  /** Why the membership changed. */
  cause: MembershipCause;
  /** The id of the event that caused it (cause `event`, `backfill`). */
  event_id?: string;
  event?: MembershipEvent;
  reason?: string;
  merged_into?: string;
  merged_from?: string[];
  profile: { features: Record<string, unknown>; traits?: Record<string, unknown> };
}

/**
 * The channel of a suppression list (AJ-27); `all` blocks every channel.
 *
 * @since unreleased
 */
export type SuppressionChannel = "email" | "sms" | "push" | "chat" | "in_app" | "ads" | "all";

/**
 * The body of a suppression_added webhook: a contact landed on a suppression list. `key` is a hash
 * (`hashed_email:<sha256>`, `hashed_phone:<sha256>`) or `subject:<key>`, never an address.
 *
 * @since unreleased
 */
export interface SuppressionAddedEvent {
  type: "suppression_added";
  channel: SuppressionChannel;
  key: string;
  reason:
    | "hard_bounce"
    | "spam_complaint"
    | "unsubscribed"
    | "manual"
    | "legal"
    | "invalid_address";
  /** `api`, `import` or `connector:<catalog id>` (the automatic feed). */
  source: string;
  createdAt: string;
}

/**
 * What `changeStream()` takes besides `onExpired` (see there).
 * @since unreleased
 */
export interface ChangeStreamParams {
  after?: string;
  subject?: string;
  names?: "current" | "legacy";
  kinds?: string[];
  signal?: AbortSignal;
}

/**
 * Yielded once by `changeStream({ onExpired: "resync" })` where changes were lost: the cursor was
 * older than the 7 days the feed keeps. Read the state of the people you follow again for the time
 * before `at`; the stream goes on after `to`.
 * @since unreleased
 */
export interface ChangeGap {
  kind: "gap";
  /** The cursor the stream had (`"0"` when it started with none). */
  from: string;
  /** The cursor it continues from: the highest change id that was removed. */
  to: string;
  /** Time of the oldest change still kept (RFC 3339). */
  at: string;
}

/** One change of the profile feed, stream or a webhook, discriminated on `kind`. */
export type ProfileChange = ChangeBase &
  (
    | {
        kind: "audience_entered" | "audience_exited";
        detail: {
          audienceId: string;
          /** @deprecated BV-DEP-0013: use audienceId */
          segmentId?: string;
          /** Why the membership changed (AJ-30); absent on changes recorded before it existed. */
          cause?: MembershipCause;
          /** The id of the event that caused it, when one did. */
          eventId?: string;
        };
        /** Deprecated name of an audience kind. */
        legacyKind?: "segment_entered" | "segment_exited";
      }
    | {
        /** Deprecated names, returned only with `names: "legacy"`. */
        kind: "segment_entered" | "segment_exited";
        detail: { audienceId: string; segmentId?: string };
        legacyKind?: "segment_entered" | "segment_exited";
      }
    | {
        kind: "interest_crossed";
        detail: { node: string; score: number; threshold: number };
      }
    | {
        kind: "score_moved";
        detail: { model: string; score: number; previous: number | null };
      }
    | { kind: "preference_changed"; detail: PreferenceChange }
    | { kind: "consent_changed"; detail: ConsentChange }
    | { kind: "trait_changed"; detail: TraitChange }
    | { kind: "state_changed"; detail: StateChange }
    | { kind: "computed_crossed"; detail: ComputedCrossed }
    | { kind: "profile_created"; detail: { profileId: string } }
  );

/** A trait took a new value or was removed (`trait_changed`, PF-107). */
export interface TraitChange {
  key: string;
  /** The value before; null when the trait was absent. */
  from?: unknown;
  /** The value after; null when the trait was removed. */
  to?: unknown;
  /** How the new value is known. */
  method?: "declared" | "observed" | "inferred";
  /** The event that made the change. */
  eventId?: string;
  /** A value over 1 KiB is left out of `from` or `to` and this is true. */
  truncated?: boolean;
}

/** The org's intent or lifecycle of the profile moved (`state_changed`, PF-107). */
export interface StateChange {
  field: "intent" | "lifecycle";
  from: string;
  to: string;
  /** When the new state began; null when not known. */
  since?: string | null;
}

/** A computed trait passed a threshold of its `notify` list (`computed_crossed`, PF-107). */
export interface ComputedCrossed {
  trait: string;
  value: number;
  /** The value last seen for the profile: its last event, or the last crossing. */
  previous?: number;
  op: "gte" | "lte";
  threshold: number;
  /** The way the value moved across the threshold. */
  direction: "up" | "down";
}

/**
 * A change as a webhook delivers it: the feed object plus `change_id` and `subject_ref`, the
 * deprecated names of `id` and `subject`.
 */
export type WebhookChange = ProfileChange & {
  /** @deprecated BV-DEP-0014: use id */
  change_id: number;
  /** @deprecated BV-DEP-0015: use subject */
  subject_ref: string;
};

/** cold, warming (5 events) or established (30 events on 3 days); GET /v1/limits has the numbers. */
export interface Maturity {
  level: "cold" | "warming" | "established";
  events: number;
  days: number;
  basis: ("network" | "context" | "first_party")[];
}

/** One state of a profile (`state` section, PF-3): its name, the number the `intent` / `lifecycle` feature carries, and since when. */
export interface ProfileStateValue<V extends string> {
  value: V;
  code: number;
  /** When the person reached it; null when that is not known. */
  since: string | null;
  /** explain: the rule that decided it and the events it counted. */
  explain?: { rule: string; events: { name: string; count: number; last: string | null }[] };
}

/** The topics of a profile context, in the order they are listed (MK-90). */
export const PROFILE_CONTEXT_TOPICS = [
  "sizes",
  "brands",
  "categories",
  "budget",
  "condition",
  "interests",
  "recent",
  "lifecycle",
  "computed",
  "risk",
] as const;
export type ProfileContextTopic = (typeof PROFILE_CONTEXT_TOPICS)[number];

/** One fact of a profile context (GET /v1/profiles/{subject}/context). */
export interface ProfileContextFact {
  topic: ProfileContextTopic;
  key: string;
  value: unknown;
  /** stated: the person or you said it. inferred: worked out from activity. observed: seen. */
  basis: "stated" | "inferred" | "observed";
  /** 0..1, on an inferred fact only. */
  confidence?: number;
  /** Interests only. */
  strength?: "strong" | "moderate" | "weak";
  /** The day the fact was last true, `YYYY-MM-DD`. */
  asOf: string;
}

/** A profile shaped for a model prompt (`profileContext`). */
export interface ProfileContextRead {
  known: boolean;
  purpose: string;
  access: { allowed: boolean; reason: string; missing: string[] };
  /** Stable while the context is equal: cache by it. */
  version: string;
  asOf: string;
  locale: string;
  summary: string;
  facts: ProfileContextFact[];
  /** `purpose: "security"` only. */
  risk?: {
    level: "unknown" | "normal" | "elevated" | "high";
    facts: ProfileContextFact[];
    /** Instructions to whoever drafts the reply, never statements about the person. */
    cautions: string[];
  };
  tokens: { estimate: number; max: number; truncated: boolean; droppedTopics: string[] };
}

/** A profile read (GET /v1/profiles/{subject}); generated from the edge OpenAPI schema `Profile`. */
export type ProfileDocument = EdgeProfile;

export function profileQuery(o: ProfileOptions): URLSearchParams {
  const q = new URLSearchParams({ purpose: o.purpose ?? "personalization" });
  if (o.include?.length) q.set("include", o.include.join(","));
  if (o.keys?.length) q.set("keys", o.keys.join(","));
  if (o.explain) q.set("explain", o.explain === "display" ? "display" : "1");
  if (o.locale) q.set("locale", o.locale);
  if (o.afterEvent) q.set("afterEvent", o.afterEvent);
  if (o.afterEvent && o.waitMs !== undefined) q.set("waitMs", String(o.waitMs));
  for (const [k, v] of sectionOptionParams(o)) q.set(k, v);
  return q;
}

export type RecommendStrategy =
  | "for_you"
  | "similar"
  | "bought_together"
  | "viewed_together"
  | "trending"
  | "new_for_you"
  | "recently_viewed"
  | "popular_in_segment"
  | "back_in_stock"
  | "price_dropped"
  | "popular"
  | "newest"
  | "recently_updated"
  | "lookalike"
  | "from_followed"
  | "ending_soon"
  | "more_from_owner"
  | "bundle_with"
  | "upcoming"
  | "upcoming_for_you"
  | "visually_similar"
  | "complements"
  | "saved_search_matches"
  | "next_best"
  | "for_query";

/**
 * Every `reason.code` of a recommend answer: a closed list (network/internal/recommend/reasons.go),
 * so a new strategy adds a value, which is an additive change. Translate from the code, not from
 * `reason.text`. `interests` is for_you's code and `interest` the re-rank's.
 */
export type RecommendReasonCode =
  | "interests"
  | "viewed_together"
  | "bought_together"
  | "similar"
  | "trending"
  | "popular"
  | "popular_in_segment"
  | "new_for_you"
  | "recently_viewed"
  | "back_in_stock"
  | "price_dropped"
  | "newest"
  | "recently_updated"
  | "lookalike"
  | "pinned"
  | "candidate"
  | "stated_preference"
  | "interest"
  | "followed_owner"
  | "ending_soon"
  | "upcoming"
  | "more_from_owner"
  | "exploration"
  | "sponsored"
  | "bundle_with"
  | "good_price"
  | "visually_similar"
  | "session"
  | "complements"
  | "query_match"
  | "saved_search"
  | "next_best"
  | "lookalike_attributes"
  | "popular_elsewhere";

/** A catalog field `fields` may select; `price` brings `previousPrice` and `currency` with it. */
export type RecommendField =
  | "title"
  | "url"
  | "image"
  | "price"
  | "previousPrice"
  | "currency"
  | "brand"
  | "category"
  | "attributes"
  | "available"
  | "stock"
  | "owner"
  | "locale"
  | "status"
  | "updatedAt"
  | "listedAt"
  | "description"
  | "condition"
  | "conditionNote"
  | "size"
  | "sizeSystem"
  | "color"
  | "material"
  | "department"
  | "gender"
  | "groupId"
  | "images"
  | "imageWidth"
  | "imageHeight"
  | "availableFrom"
  | "availableUntil"
  | "kind"
  | "authenticity"
  | "riskScore"
  | "ownerStatus"
  | "ownerRating"
  | "referencePrice"
  | "priceVsReference"
  | "offers"
  | "offer";

/** Answered with every item whatever `fields` selects; naming one changes nothing. */
export type RecommendAlwaysField =
  | "id"
  | "itemId"
  | "score"
  | "relevance"
  | "scores"
  | "reason"
  | "source"
  | "asOf";

/**
 * One diversity rule (RC-55): at most `max` items per value of `field` (a hard cap) and `minGap` items
 * between two of one value (best effort, so a list is never shortened by it). Send `max`, `minGap` or both.
 */
export interface RecommendDiversity {
  field: string;
  max?: number;
  /** 1 to 20. */
  minGap?: number;
}

export interface RecommendRule {
  /**
   * id, brand, category, owner, locale, currency, condition, size, sizeSystem, color, material, department,
   * gender or attributes.<key>; for `range` also price, previousPrice, referencePrice, priceVsReference,
   * stock, sell_score, createdAt, updatedAt and restockedAt; `decay` takes the three time fields.
   */
  field: string;
  /** One matcher of `value`, `values`, `range` or `decay`. */
  value?: string;
  /** Any of these values (at most 100, case-sensitive). */
  values?: string[];
  /** A number range (a time range takes RFC 3339 text or unix seconds); an item with no value never matches. */
  range?: RecommendRuleRange;
  /** createdAt, updatedAt or restockedAt: a half-life from `1h` to `365d` (units h, d, w); the effect is weight x 0.5^(age / decay). */
  decay?: string;
  /** With price, previousPrice or referencePrice: ISO 4217; other currencies never match. */
  currency?: string;
  weight?: number;
  /** eq (default) matches the value; lt, lte, gt and gte compare numerically on sell_score, price, stock, riskScore, ownerRating, attributes.<key> or owner.<key>. */
  op?: "eq" | "lt" | "lte" | "gt" | "gte";
}

/** The bounds of a rule `range`: at least one; numbers, or times (RFC 3339 text or unix seconds) on createdAt, updatedAt and restockedAt. */
export interface RecommendRuleRange {
  gte?: number | string;
  gt?: number | string;
  lte?: number | string;
  lt?: number | string;
}

/**
 * A rule that names a stated list instead of a value (RC-54): it matches an item whose `field` is in the
 * subject's list for `preference` (a brand without regard to case, a category with the prefix rule, any
 * other field exactly), for example `{ preference: "followed_owners", field: "owner", weight: 0.5 }`. It
 * needs the subject's consent; without it, or with an empty list, it does nothing.
 */
export interface RecommendPreferenceListRule {
  /** A standard or custom string-list preference key, such as `followed_owners`. */
  preference: string;
  field: string;
  weight?: number;
}

/** A number range for an attribute match: at least one bound. */
export interface RecommendRange {
  gte?: number;
  gt?: number;
  lte?: number;
  lt?: number;
}

/** A comparison on one attribute (MK-107): every part given must hold. The names riskScore, ownerRating, authenticity, kind, price and stock read the item's own field. */
export interface RecommendComparison {
  eq?: string | number | boolean;
  ne?: string | number | boolean;
  in?: Array<string | number | boolean>;
  /** true: the item has the attribute; false: it has not. */
  known?: boolean;
  gte?: number;
  gt?: number;
  lte?: number;
  lt?: number;
}
/** One value of `filters.attributes` or `filters.excludeAttributes`: a scalar (equal), a list of up to 100 (any of) or a number range. */
export type RecommendAttributeMatch =
  | string
  | number
  | boolean
  | Array<string | number | boolean>
  | RecommendRange
  | RecommendComparison;

/** The filters of a recommend request (docs/recommendations.md, "Every filter, and how it matches"). */
export interface RecommendFilters {
  /** Keep items with a listing (offer) on one of these channels, at most 20, and with `inStock` (the default) an available one; an item with no offers never matches. Each item then carries `offer`, the matching listing. */
  channels?: string[];
  priceMin?: number;
  priceMax?: number;
  /** Keep items priced at least this share of their `referencePrice` (0.8 = at most 20% under). An item with no reference price does not pass. */
  priceVsReferenceMin?: number;
  /** Keep items priced at most this share of their `referencePrice` (0.8 = at least 20% under). */
  priceVsReferenceMax?: number;
  /** Restrict: keep only items priced in this currency; nothing is converted. Not with `displayCurrency`. */
  currency?: string;
  /** Convert: the buyer's ISO 4217 currency. `priceMin` and `priceMax` are amounts in it; items in any currency stay candidates and carry `displayPrice`. A currency without an exchange rate answers 400. Not with `currency`. */
  displayCurrency?: string;
  /** `price_dropped`: keep items whose price fell by at least this percent of the pre-drop price (0 to 100). */
  minDropPercent?: number;
  /** How recent the change must be, in days (1 to 365): `price_dropped` (default 30), `back_in_stock` and `new_for_you` (default 14). */
  withinDays?: number;
  /** A category also covers the ones below it: `Shoes` matches `Shoes > Running` and `Shoes/Running`, not `Shoestring`. */
  categories?: string[];
  brands?: string[];
  owners?: string[];
  locale?: string;
  /** Per attribute: a value, a list (any of) or a range `{gte, gt, lte, lt}`. Every key must match. */
  attributes?: Record<string, RecommendAttributeMatch>;
  /** Drops an item whose attribute matches any entry (same shapes as `attributes`). */
  excludeAttributes?: Record<string, RecommendAttributeMatch>;
  /** At most 1000 owners. */
  excludeOwners?: string[];
  /** At most 100 brands. */
  excludeBrands?: string[];
  /** At most 100 categories; each also excludes the ones below it. */
  excludeCategories?: string[];
  /** RFC 3339: only items listed at or after it. */
  createdSince?: string;
  /** `true`: only items with an image; `false`: only items without. */
  hasImage?: boolean;
  /** Item conditions; any-of (RC-17). */
  conditions?: CatalogItemCondition[];
  /** Sizes, any-of; with `sizeSystem` an item that names another size system does not pass. */
  sizes?: string[];
  sizeSystem?: string;
  colors?: string[];
  materials?: string[];
  departments?: string[];
  genders?: CatalogItemGender[];
  inStock?: boolean;
  /** `bundle_with`: how many items the bundle needs (1 to 100); the answer's `bundle.missing` says how many the owner is short, and the default limit rises to it. */
  minItems?: number;
  excludeSeen?: boolean;
  /** Default true. `false` lets an anchor that also ranks stay in `viewed_together` and `bought_together`. */
  excludeAnchors?: boolean;
  excludePurchased?: boolean;
  excludeIds?: string[];
  /**
   * Keep only items the person viewed, saved or made an offer on within `seenWithinDays`. Needs
   * consent: with no subject or no consent the answer is empty (`fallback` `no_subject` or
   * `no_consent`) and `fallbacks` defaults to `[]`. Allowed with `back_in_stock`, `price_dropped`,
   * `newest`, `popular` and `trending`.
   */
  interactedOnly?: ("viewed" | "saved" | "offered")[];
  /** How far back a view, save or offer counts (1 to 365, default 30). */
  seenWithinDays?: number;
  /** How far back a purchase counts for `excludePurchased` (1 to 400, default 365). */
  purchasedWithinDays?: number;
  /** Keep items of these sale kinds (MK-48): fixed, auction, drop, group_buy, show. */
  kinds?: Array<"fixed" | "auction" | "drop" | "group_buy" | "show">;
  /** The window of the `ending_soon` strategy in hours, 1 to 720 (default 72). */
  endsWithinHours?: number;
  /** The window of the `upcoming` and `upcoming_for_you` strategies in hours, 1 to 720 (default 168). */
  startsWithinHours?: number;
  /** Return items whose authenticity is `flagged` too (MK-107); by default they are left out of every answer. */
  includeFlagged?: boolean;
  /** Re-rank mode: drop candidate ids the catalog does not hold (removed reason `unknown`). */
  knownOnly?: boolean;
  /** The same switch as `knownOnly`. */
  strict?: boolean;
}

/** First request and session of a visitor (POST /v1/lookalike `context`). */
export interface LookalikeContext {
  referrer?: string;
  utm?: { source?: string; medium?: string; campaign?: string };
  userAgent?: string;
  landingUrl?: string;
  /** What the landing page is about: a taxonomy node id or the catalog's own category (RC-98). Resolved after `landingItemId`. */
  landingCategory?: string;
  /** The catalog item the landing page shows; resolved first (RC-98). */
  landingItemId?: string;
  /** The seller or store the landing page belongs to; resolved last of the three (RC-98). */
  landingOwner?: string;
  /** 0-23, the visitor's local hour. */
  localHour?: number;
  /** The session so far, at most 50 (RC-99). for_you, new_for_you and a re-rank read them as the current visit (RC-67). */
  events?: LookalikeEvent[];
}

/**
 * One session event. `viewed`, `searched` (itemId or query), `added_to_cart`, `saved` and `offer_made`
 * name an itemId (or a query for searched); `followed_owner` names an owner; `filtered` names a
 * category or a price range. Weights: viewed, searched and filtered 1; saved and followed_owner 2;
 * added_to_cart and offer_made 3. `size` is at most 64 characters; a price range counts by its midpoint.
 */
export interface LookalikeEvent {
  type:
    | "viewed"
    | "searched"
    | "added_to_cart"
    | "saved"
    | "offer_made"
    | "followed_owner"
    | "filtered";
  itemId?: string;
  query?: string;
  owner?: string;
  category?: string;
  brand?: string;
  size?: string;
  priceMin?: number;
  priceMax?: number;
}

export interface LookalikeOptions {
  subject?: { anonymousId?: string; accountId?: string } | null;
  /** The site's consent banner state; without it only non-personal context is used. */
  consent?: { purposes: string[] } | null;
  /** `site` (default): this site only. `network` needs sharing and the visitor's stored consent. `auto`: site first, network when the site has too little support (counts toward the 10 network queries per property and client address per day). A spent daily budget answers `budget_exhausted` with `retryAfter`. */
  scope?: "site" | "network" | "auto";
  outcomes?: string[];
  explain?: boolean;
  /** Edge deadline in ms (20..3000): past it the answer is `{status: "deadline", fallback: "deadline"}`. */
  timeoutMs?: number;
}

/** Why a subject has no score from a model (PF-93); `unknown_subject` only in a bulk read. */
export type ScoreReason =
  | "model_untrained"
  | "opted_out"
  | "no_consent"
  | "not_in_population"
  | "too_few_events"
  | "pending"
  | "unknown_subject";

/** One subject's entry in a bulk score read. */
export interface ScoreEntry {
  subject: string;
  status: "scored" | "not_scored";
  reason?: ScoreReason;
  score: number | null;
  /** The percentile band of the score (the model's `bands`); null before the first full run. */
  band: string | null;
  /** 0 to 100; null before the first full run. */
  percentile: number | null;
  scoredAt: string | null;
}

/** The answer of `scores(name, subjects)`: one entry per subject, in request order. */
export interface ScoreLookup {
  name: string;
  scores: ScoreEntry[];
}

export interface LookalikeScoreOptions {
  subject?: { anonymousId?: string; accountId?: string } | null;
  context?: LookalikeContext | null;
  /** Also answer which dimensions of the subject or context sit closest to the seed (`explain`) and the shared values (`explainValues`); site seeds only. */
  explain?: boolean;
}

/** The answer of POST /v1/lookalike: one type per `status`; any status but `ok` carries no numbers. */
export type { LookalikeResponse, LookalikeScoreResponse } from "./edge-types.gen.js";
/** The `ok` answer of POST /v1/lookalike/score. */
export type LookalikeScore = LookalikeScoreOk;

export type { LookalikeOk, Preferences, PreferencesCleared } from "./edge-types.gen.js";
/** The preferences document returned by preferences.get/clear. */
export type PreferencesDocument = Preferences;

/** Request body with absent and null fields dropped (conformance `lookalike`). */
export function lookalikeBody(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== undefined && v !== null),
  );
}

/** A rule for one stated preference key (MK-42): off ignores it, lift multiplies a matching item's score by 1 + weight, filter drops an item that carries the field and does not match. */
export interface RecommendPreferenceRule {
  mode: "off" | "lift" | "filter";
  /** Lift only, 0 to 5, default 0.5 (x1.5). */
  weight?: number;
}

/** A price range the person shops in (`price_band`): 0 <= min <= max, an ISO-4217 currency. */
export type PriceBand = { min: number; max: number; currency: string };

/** A price range for one category (an entry of `price_bands`): a taxonomy node such as `fashion/watches`, or the site's own category label. */
export type CategoryPriceBand = PriceBand & { category: string };

/** One entry of the `sizes` preference (PF-72): a size in one garment domain. At most 100 entries, none twice. */
export interface SizeEntry {
  /** shoes (or footwear), tops, bottoms, dresses or outerwear. */
  domain: "shoes" | "footwear" | "tops" | "bottoms" | "dresses" | "outerwear";
  /** The size as written in its system: `10.5`, `44.5`, `M`. 1 to 32 characters. */
  value: string;
  /** us, uk, eu, fr, it, jp, au, intl, alpha, cm, in or mondopoint; without one the catalog's or org's system is assumed. */
  system?: string;
  /** Which table of the domain the value is read in; the men's table (dresses: the women's) when left out. */
  scale?: "mens" | "womens" | "kids" | "unisex";
  /** Kept with the entry, not compared. */
  width?: string;
  length?: string;
}

/** The intent of one conversation (MK-94), for one call: it overrides the stored preferences, applies without consent and is stored only when `persist` is true. */
export interface RecommendSession {
  /** Replaces the stored brand preference for this call. At most 20. */
  brands?: string[];
  /** Taxonomy nodes or categories asked for. At most 20. */
  categories?: string[];
  /** Replaces the stored size preference for this call. At most 20. */
  sizes?: string[];
  /** A hard filter: nothing outside the range is returned. */
  priceMin?: number;
  priceMax?: number;
  /** ISO 4217; required with a price when the catalog holds more than one currency. */
  currency?: string;
  /** Left out of the answer; at most 100 each. */
  avoid?: { brands?: string[]; categories?: string[]; ids?: string[] };
  /** Items the conversation is about: similar, viewed_together and bought_together rank around them. */
  anchors?: string[];
  /** Also record what the session named as inferred preferences. Server credentials only; needs `actor` and a subject. */
  persist?: boolean;
  /** Who the preferences are recorded as, for example `agent:shop`. */
  actor?: string;
  /** Confidence recorded with persisted preferences, default 0.6. */
  confidence?: number;
}

/** The made-up person of `RecommendRequest.simulate` (RC-88; server keys only). */
export interface RecommendSimulate {
  /** Taxonomy node id -> weight 0..1 (at most 200). for_you ranks by the cosine with an item's taxonomy. */
  interests?: Record<string, number>;
  /** Stated preferences: liked `brand` and `size`, and the brands, items and nodes it never wants. */
  preferences?: {
    brand?: string[];
    size?: string[];
    hidden_brands?: string[];
    not_interested?: string[];
  };
  /** Item ids it viewed, newest first (at most 100): excluded by default, and the anchors. */
  viewed?: string[];
  /** Item ids it bought (at most 100): excluded by default. */
  purchased?: string[];
}

/** The one recommend body (REC-12). */
export interface RecommendRequest {
  /** The id you send as the event subject; omit for anonymous (non-personal) recommendations. */
  subject?: string;
  /**
   * The arrival context (referrer, utm, userAgent, landingUrl, landingCategory, landingItemId,
   * landingOwner, localHour 0-23, events). The lookalike strategy requires it for a visitor with no
   * `subject`; for_you, new_for_you and a re-rank read `events` as the current visit (RC-67: reason
   * `session`, source `request_context`, `rules.sessionBlend`; with no subject `consent.purposes`
   * must hold recommendations, personalization or personalization_site, else fallback
   * `no_consent`); every other strategy ignores it. Validated
   * on every request (a bad value answers 400 by field path). `country` and `subdivision` are the
   * stated place for the region's consent default (CS-3, server credentials): the edge reads and
   * removes them first. `device` names the device class the answer log keeps (RC-84), for example
   * "desktop", "mobile", "tablet" or "tv"; a server key that sends none is logged as "server".
   */
  context?: LookalikeContext & { country?: string; subdivision?: string; device?: string };
  /** Rank for one of the person's wearers (PF-20): its sizes stand in for the person's own. 422 `wearer` when the person has none with this id. */
  wearer?: string;
  /**
   * The language of `reason.text`: a BCP 47 tag (en, es, fr, de, it, pt, nl, ja ship; `pt-BR` reads as
   * `pt`, anything else as `en`). The texts are the org's explanation templates (MK-98). Without it
   * the default English texts are returned. It also picks the item's `translations` (RC-34): the exact
   * tag, else the language (`es-MX` reads `es`), else the item's own title, url and image; the item's
   * `locale` then names the tag served. `filters.locale` does the same when this is not sent.
   */
  locale?: string;
  /**
   * Lookalike strategy only: the banner state for this visitor. `personalization_site` lets the
   * lookalike use the visitor's personal dimensions. It never grants network use and never grants
   * the request purpose: `personalized` is decided by stored consent.
   */
  consent?: { purposes: string[] };
  /**
   * Who is asking. An agent (kind "agent") is answered without the subject's recently viewed
   * items, and its views never feed what the next caller sees.
   */
  actor?: Actor;
  /** A slot defined in config: supplies catalog, strategy, filters, rules and an experiment. */
  slot?: string;
  catalog?: string;
  strategy?: RecommendStrategy;
  /** Anchor item for similar, viewed_together, bought_together and more_from_owner. */
  itemId?: string;
  /** Anchor items (at most 50), each an id or `{id, weight}`; replace `itemId` (sending both is a 400 naming `itemId`) and, as anchors, `seenIds`. `similar` averages over them; the pair strategies multiply each anchor's counts by its weight. */
  itemIds?: Array<string | { id: string; weight?: number }>;
  /** `bundle_with`: the items in the cart, besides or instead of `itemId` (at most 100). The bundle is of the owner of `itemId`, else the owner most of them share. They are left out of the answer. */
  cartItemIds?: string[];
  segmentId?: string;
  /** Where the answer is shown (MK-86): the word of `context.surface`, for example `email`. */
  surface?: string;
  /** Re-rank mode: rank only these ids (search results, an email's candidates). */
  candidateIds?: string[];
  /** Re-rank with attributes: brand, size, category, price (number or {amount, currency}) and any other attribute. */
  candidates?: Array<{
    id: string;
    brand?: string;
    size?: string | number;
    category?: string;
    price?: number | { amount: number; currency?: string };
    currency?: string;
    /** Your own score for the candidate (any scale, higher is better): the caller side of `personalWeight`. */
    score?: number;
    /** Re-rank: this candidate's item vector in the catalog's declared space, for an id the catalog does not store. Never stored. */
    vector?: number[];
    [attr: string]: unknown;
  }>;
  seenIds?: string[];
  filters?: RecommendFilters;
  rules?: {
    pin?: string[];
    boost?: Array<RecommendRule | RecommendPreferenceListRule>;
    bury?: Array<RecommendRule | RecommendPreferenceListRule>;
    /** How much the price and condition the person tends to pick lift an item (0 to 1; defaults 0.4 and 0.2; 0 turns a part off). */
    affinity?: { price?: number; condition?: number };
    /** The weight of the stated brand and size (0 to 5, default 0.5); `perField` lifts brand and size separately. */
    statedPreference?: { weight?: number; perField?: boolean };
    /** `false` keeps the network's interests out of the ranking. Sending `rules` replaces the slot's rules, so repeat it. */
    networkInterests?: boolean;
    /** One rule or a list of up to 5, all enforced together (RC-55). */
    diversity?: RecommendDiversity | RecommendDiversity[];
    /**
     * `groupId` (default): one item per variation group (items sharing `groupId`): the pinned member,
     * else the in-stock one in the subject's stated size, else the best scored. `none`: every member.
     * Re-rank (`candidateIds`) is never thinned unless `groupId` is sent; thinned ids are `removed` with
     * reason `collapsed`.
     */
    collapse?: "groupId" | "none";
    /** Fills `ceil(limit x share)` positions with catalog items the strategy did not rank (reason `exploration`, `exploration: true`). `share` is 0 to 0.5. */
    explore?: { share: number };
    /** RC-62: for_you and new_for_you: how much the person's recent items lift items that look like them, per vector space (0 to 1, default 0.3). */
    vectorBlend?: number;
    /** RC-67: for_you, new_for_you and re-rank: how much the events of the current visit (`context.events`) add to the stored taste, 0 to 1 (default 0.6; 0 turns the visit off). */
    sessionBlend?: number;
    /** RC-63, `complements`: the weights (0 to 1; 0 turns a term off) of the score: price 0.2, style 0.2, owner 0.1, coBuy 0.15. */
    complements?: { weights?: { price?: number; style?: number; owner?: number; coBuy?: number } };
    /**
     * RC-68: demote (score x (1 - weight), default weight 0.8), or with `exclude` leave out, an item the
     * subject was shown `after` (1 to 50) times within `withinDays` (1 to 30) days and never clicked.
     * Needs the org's `impressionMemory` and the subject's consent; otherwise the answer's `warnings`
     * has `fatigue_inactive`. A pinned item is never fatigued.
     */
    fatigue?: { after: number; withinDays: number; weight?: number; exclude?: boolean };
  };
  /**
   * RC-69: paid candidates placed at fixed 1-based `positions` among the organic items. A candidate
   * passes what an organic item passes and reaches `minRelevance` (default 0.3); the best `max` by
   * relevance (ties: higher `bid`, then id) are placed with `sponsored: true` and reason `sponsored`.
   * The bid is never returned. A slot may store positions, minRelevance and max.
   */
  sponsored?: {
    /** At most 200. */
    candidates?: Array<{ id: string; bid?: number }>;
    /** At most 10, each at most `limit`. */
    positions?: number[];
    minRelevance?: number;
    max?: number;
  };
  /**
   * RC-61: tunes the `similar` strategy. `weights` are -1 to 5 per field (taxonomy, category, brand,
   * owner, price, attributes, department, gender, size, condition, color, material, or
   * `attributes.<key>`; a negative weight is a penalty); a field you leave out keeps its default.
   * `mustMatch` lists fields a candidate must share with the anchor (a size is compared through the size
   * conversion table: a US 10.5 and an EU 44.5 are one size); a field the anchor lacks is void and comes
   * back in `similarityIgnored`. `priceScale` (default 2) is the price ratio at which the price match
   * reaches 0. A slot may store it; `reason.matched` names the fields that matched.
   */
  similarity?: {
    weights?: Record<string, number>;
    mustMatch?: string[];
    priceScale?: number;
  };
  /**
   * Re-rank mode (needs `candidateIds` or `candidates`): blend your order with the personal ranking,
   * `(1 - w) * caller + w * personal`. 0 keeps your order (by `candidates[].score`, else by position),
   * 1 is the personal order with candidates that have no signal after it. The answer's strategy is
   * `blend` and each item carries `scores`.
   */
  personalWeight?: number;
  /**
   * What the person searched for (at most 256 characters). With `candidateIds` or `candidates` the
   * re-rank is query-aware: taste counts fully only on items that match the query, and each item's
   * `scores.query` says how well it matched. Without candidates the catalog rows whose title, brand
   * or category match the text are the candidates (strategy `for_query`, `personalWeight` defaults
   * to 0.5 with the text rank as the caller side). Token matching only: no typo tolerance, no
   * synonyms. The text is used for this read only and is not stored.
   */
  query?: string;
  /** Your id of this search: echoed on the answer, and sent as `searchId` on the `searched`,
   * `recommendation_shown` and `recommendation_clicked` events of the search. */
  searchId?: string;
  /**
   * `saved_search_matches` (RC-73): only items that matched a saved search after this time (RFC 3339;
   * default 14 days ago). Send the answer's `nextSince` to read what is new since. Not with another strategy.
   */
  since?: string;
  /** `saved_search_matches`: read only these saved searches (at most 50 ids); default all of the person's. */
  savedSearchIds?: string[];
  /** Skip this many ranked items before `limit` (0 to 900); with `query`, `candidateIds` or `candidates`. */
  offset?: number;
  /**
   * Whose interests from the profile the ranking reads (MK-6): `"buy"` (default, the person's
   * taste), `"sell"` or `"source"`. What a seller lists never raises a buyer's brand affinity.
   */
  interestContext?: "buy" | "sell" | "source";
  /**
   * Item-vector blend (MK-40; needs a declared vector space on the catalog). `vector` (0..1) is the
   * weight of vector similarity: `similar` scores `w * similarity + (1 - w) * catalog score`
   * (default 0.7), `for_you` adds `w * similarity` to the taste score (default 0.3). 0 ignores the
   * vectors. A slot's weights apply unless you set them here.
   */
  weights?: {
    vector?: number;
    /** RC-62: per declared vector space, 0 to 1: how much `similar` adds that space's cosine to the anchor (default 0). */
    vectors?: Record<string, number>;
  };
  /** RC-62, `visually_similar`: rank against this instead of the anchor's stored vector: `values` (exactly the space's dimension; search by photo) or `text` (a computed space; search by words). `space` defaults to `image`, else the catalog's first. */
  vector?: { space?: string; values?: number[]; text?: string };
  /** Stay inside one catalog owner (a store): candidates and popularity come from that owner only. */
  scope?: { owner: string };
  /** Rules per stated preference key, on top of the slot's; a key here overrides the slot's. */
  preferences?: Record<string, RecommendPreferenceRule>;
  /** The intent of this conversation, for this call only. */
  session?: RecommendSession;
  /** Audience ids the person is known to belong to (MK-119, at most 20): they count as membership for an item's `visibleTo` and `visibleFrom`. Server keys only. */
  entitlements?: string[];
  /**
   * Rank for a made-up person instead of a stored one, to build and test before there is traffic
   * (RC-88). Nothing is read about `subject`: no consent check, no stored profile, no engine call.
   * Needs a server key on a dev or test-mode property: anything else answers 403
   * `simulate_not_allowed`. The answer has `simulated: true` and a `recId` starting `sim_`, is not
   * logged, and feedback sent with that `recId` is dropped. `{}` is a consented person with no
   * signal (the cold start, on purpose). Not combinable with `session.persist` or `wearer`.
   */
  simulate?: RecommendSimulate;
  /** 1 to 100; up to 1000 in re-rank mode (`candidateIds` or `candidates`). */
  limit?: number;
  /**
   * The non-personal strategies tried, in order, when the requested one finds nothing (RC-51):
   * `trending`, `popular`, `newest`, `popular_in_segment` (needs `segmentId`), `back_in_stock`,
   * `price_dropped`; at most 5. Absent: the slot's `fallbacks`, else trending, popular, newest.
   * `[]`: none; the answer is then empty and `fallback` says why.
   */
  fallbacks?: RecommendFallback[];
  /** Fewer items than this (0 to `limit`) answers an empty list with `fallback: "below_min"` and `available`. A slot can store a default. */
  minItems?: number;
  /** `true` fills a list shorter than `limit` from `fallbacks`; each added item has `fallback: true`. The answer's `toppedUp` counts them. */
  topUp?: boolean;
  /**
   * RC-76: `true` adds `explain` to the answer and to every item: the stage counters, the strategies
   * tried, the consent verdict, and per item its score by term and the rules that moved it. Server
   * credentials only (a public key gets 403 `server_only`).
   */
  explain?: boolean;
  /**
   * RC-76: up to 100 item ids to account for. The answer's `whyNot` names, for each, the stage that
   * left it out or its place in the list. A personal cause (viewed, purchased, hidden) is named only
   * when the subject's consent allowed it to be read. Server credentials only.
   */
  whyNot?: string[];
  /**
   * `true` stores the whole ranked list (up to 1000 items) under the answer's `recId` for 30 minutes
   * after its last read (RC-50) and answers `nextCursor`; send it as `cursor` for the next page, or
   * use `recommendPages`. Not with `candidateIds`, `candidates` or `query` (those page with `offset`).
   * A slot can store a default.
   */
  paging?: boolean;
  /**
   * The `nextCursor` of an earlier paged answer: the next `limit` items of the same list, the same
   * `recId`. Only `limit`, `fields` and `subject` may accompany it. An expired list answers
   * `410 cursor_expired`: start again without a cursor.
   */
  cursor?: string;
  /**
   * Blend 2 to 5 strategies into one list (RC-58): each is ranked on its own and the lists are
   * interleaved by `share`, an item once. The answer's strategy is `mix`, `mix` says how many items
   * each component served and each item names its `strategy`. Not with `strategy`, `candidateIds`,
   * `candidates`, `query`, `offset` or `personalWeight`. A slot can store a default.
   */
  mix?: RecommendMixEntry[];
  /**
   * Links that resolve when followed (RC-91): every item answers a `clickUrl` (and an `imageUrl`)
   * that records the click and goes to the item, or to a similar one when it has sold. `true` is the
   * defaults. For emails and messages; needs the property secret (a public key answers 400
   * `links_server_only`). At most `limit` 100. A slot may store the setting; `false` turns it off.
   */
  links?: boolean | RecommendLinks;
  purpose?: Purpose;
  /**
   * Catalog fields to return per item (at most 32; an unknown name answers 400 naming `fields[n]`).
   * The names in `RecommendAlwaysField` are always returned. `price` brings `previousPrice` and
   * `currency`; `available` comes with `price`, `stock` or when named; `updatedAt` only when named.
   */
  fields?: Array<RecommendField | RecommendAlwaysField>;
  /**
   * How long this call waits, in ms (20..60000; default the client's `recommendTimeoutMs`, 1000).
   * The call is one attempt and ends at this time; the request asks the edge to answer 50 ms
   * sooner, so a slow engine gives the non-personal list with `fallback: "deadline"` and
   * `personalized: false` before this client gives up. A call that sets it is a POST, never the
   * shared GET.
   */
  timeoutMs?: number;
  /**
   * `true` throws when the call fails (a BivrothaError for a status, a timeout or a network error).
   * By default a 429, a 5xx, a timeout and a network error resolve an empty list with
   * `fallback: "unavailable"` and `error`; a 400, 401, 403, 404, 413 or 421 always throws.
   */
  throwOnError?: boolean;
}

/** One component of a `mix` (RC-58); the shares are relative and normalised to sum to 1. */
export interface RecommendMixEntry {
  strategy: RecommendStrategy;
  /** Greater than 0. */
  share: number;
  /** Anchor item of this component alone (similar, bought_together, viewed_together). */
  itemId?: string;
  /** Anchor items of this component alone (at most 50). */
  itemIds?: string[];
  /** Segment of this component alone (popular_in_segment). */
  segmentId?: string;
}

/** What one component of a blended answer served. */
export interface RecommendMixServed {
  strategy: RecommendStrategy;
  /** The normalised share. */
  share: number;
  /** How many of the returned items this component supplied. */
  served: number;
  /** Why it supplied nothing: `no_subject`, `no_consent`, `cold_start`, `unknown_item` ... */
  fallback?: string;
}

/**
 * The options of `links` (RC-91).
 * @since unreleased
 */
export interface RecommendLinks {
  /** `similar` (default): a followed link whose item is gone lands on a similar available item; `original`: the item's own url with `bv_unavailable=1&bv_rec=<recId>` added. */
  onUnavailable?: "similar" | "original";
  /** Where a link goes when nothing usable is left, and when it has expired. https only. */
  fallbackUrl?: string;
  /** Days the links work: 1 to 90, default 30. */
  ttlDays?: number;
  /** `false` leaves out `imageUrl`. Default `true`. */
  image?: boolean;
}

/** A strategy `fallbacks` may name: none reads the person's own data. */
export type RecommendFallback =
  | "trending"
  | "popular"
  | "newest"
  | "popular_in_segment"
  | "back_in_stock"
  | "price_dropped";

/**
 * The body of `recommendBatch` (RC-48): the person stated once, one to ten rails. A rail is a
 * recommend body without `subject`, `purpose`, `seenIds`, `context` and `consent`, which the
 * batch states once; a rail that sends one is refused by name.
 */
export interface RecommendBatchRequest {
  subject?: string;
  purpose?: Purpose;
  /** Item ids left out of every rail. */
  seenIds?: string[];
  context?: RecommendRequest["context"];
  consent?: RecommendRequest["consent"];
  /** `true`: the rails run in order and an item appears only in the first rail that picks it. */
  dedupe?: boolean;
  requests: Array<
    Omit<RecommendRequest, "subject" | "purpose" | "seenIds" | "context" | "consent">
  >;
}

/** A rail that failed on its own; the other rails answered. */
export interface RecommendBatchError {
  error: string;
  message: string;
  fields: Array<{ path: string; rule: string }>;
  docs?: string;
  retryable?: boolean;
}

/** The answer of `recommendBatch`: one entry per rail, in order. */
export interface RecommendBatchResponse {
  /** `true` when any rail read the person's own data. */
  personalized: boolean;
  results: Array<RecommendResponse | RecommendBatchError>;
}

/** The item a reason names, ready to show (RC-74): title, image and url are in the request's locale. */
export interface RecommendReasonAnchor {
  id: string;
  title?: string;
  image?: string;
  url?: string;
}

/** A rule that moved an item's score (RC-76). `multiplier` is the factor applied; a pin has none. */
export interface RecommendRuleHit {
  rule: "stated_preference" | "session" | "boost" | "bury" | "pin" | "fatigue";
  field?: string;
  value?: string;
  multiplier?: number;
}

/** `explain` of an item: `components` (taste, coSignal, popularity, taxonomy, ...) add up to `base`; `final` is the score. */
export interface RecommendItemExplain {
  base: number;
  final: number;
  components: Record<string, number>;
  rules?: RecommendRuleHit[];
}

/** `explain` of an answer (request `explain` or `whyNot`, server credentials). */
export interface RecommendExplain {
  /** The funnel: head, signal, afterFilters, scored, afterDiversity, returned. */
  stages: {
    head: number;
    signal: number;
    afterFilters: number;
    scored: number;
    afterDiversity: number;
    returned: number;
  };
  strategiesTried: string[];
  consent: { personalized: boolean; reason?: string };
  /** Milliseconds per pipeline stage (catalog, engine, signals, lookalike, rank). */
  timingsMs?: Record<string, number>;
}

/** One answer of `whyNot`: the stage that left the item out, or `returned` with its position. */
export interface RecommendWhyNot {
  id: string;
  stage:
    | "not_in_catalog"
    | "not_a_candidate"
    | "filtered"
    | "excluded"
    | "sensitive"
    | "no_signal"
    | "diversity"
    | "limit"
    | "returned";
  /** The filter, the exclusion, the strategy that scored 0, the rank below the cut or the position. */
  detail?: string;
}

export interface RecommendedItem {
  id: string;
  /** `next_best`: how much more often the people who took this action reached its goal than similar people who did not, with the 95% interval. Observational, not a promise; present only with at least 50 takers and `lo` above 1. */
  expectedLift?: ExpectedLift;
  /** Same as id (for clients of the pre-1.0 response). */
  itemId: string;
  /** Orders items within one answer; use `relevance` for thresholds. */
  score: number;
  /** The strategy's own score on 0..1 before any rule; comparable across requests for one strategy. */
  relevance: number;
  /** Re-rank with `personalWeight` or `candidates[].score`: the two sides of the blend, each 0..1. */
  scores?: { caller: number; personal: number; query?: number };
  /** `signal` (similar, for_you): `vector` when item vectors lifted the score, `catalog` when only catalog fields did. */
  reason: {
    code: RecommendReasonCode;
    text: string;
    itemId?: string;
    signal?: "vector" | "catalog";
    /** `session_intent`: what of the session the item satisfied. `similar`: what it shares with the anchor (taxonomy, category, brand, `attributes.<key>`, size, ...). */
    matched?: string[];
    /** `followed_owner`: what the person follows that this item came from. */
    target?: { type: "seller" | "store" | "owner" | "brand" | "category"; id: string };
    /** The item `itemId` names, ready to show (RC-74). */
    anchor?: RecommendReasonAnchor;
    /** What a stated preference or an interest matched on: `brand`, `size`, `category`. */
    field?: string;
    /** The value of `field` (`Nike`, `10.5`). */
    value?: string;
    /** `followed_owner`: the owner of this item that the subject follows. */
    owner?: string;
    /** `back_in_stock` and `price_dropped`: how the person touched the item (the strongest wins). */
    interaction?: "offered" | "saved" | "viewed";
    /** `viewed_together`, `bought_together`, `for_you` co-visits: the level of the signal behind this item (RC-60). */
    level?: SignalLevel;
  };
  /** The stated preference keys that lifted this item (a preference rule matched). */
  preferences?: string[];
  /** With `explain` or `whyNot`: this item's score by term and the rules that moved it (RC-76). */
  explain?: RecommendItemExplain;
  /** `true` on an item `rules.explore` added; its `reason.code` is `exploration`. */
  exploration?: boolean;
  /** `true` on an item `topUp` added from a fallback strategy; its `reason.code` says which. */
  fallback?: boolean;
  /** `true` on an item placed by `sponsored` (RC-69): show the Sponsored label. */
  sponsored?: boolean;
  /** Blended answers: the component (strategy) that supplied this item. */
  strategy?: RecommendStrategy;
  /** With `links`: the url to put in the email or message. Followed, it records the click and goes to the item (or a similar one when it is gone). */
  clickUrl?: string;
  /** With `links` (and `image` not false): the picture of the item the click would land on; it records nothing. */
  imageUrl?: string;
  /** Provenance of the reason (NET-6): first_party, profile_interests, request_context or catalog. */
  source?: "first_party" | "profile_interests" | "catalog" | "request_context";
  /** When the ranking was computed. */
  asOf?: string;
  title?: string;
  url?: string;
  image?: string;
  price?: number;
  previousPrice?: number;
  currency?: string;
  /** The price in `filters.displayCurrency`, rounded to its minor unit. Indicative (the daily reference rate, see `fxAsOf`); never a charge amount. */
  displayPrice?: number;
  /** The currency of `displayPrice`. */
  displayCurrency?: string;
  /** When the price last fell (the latest drop; a second drop inside 30 days keeps `previousPrice` at the original price). With `price`. */
  priceDroppedAt?: string;
  /** Percent under `previousPrice`, one decimal (30 = 30% off). With `price`, whenever `previousPrice` is above `price`. */
  dropPercent?: number;
  /** With `fields: ["referencePrice"]`: the item's usual price in its currency, as sent or computed. */
  referencePrice?: number;
  /** With `fields: ["priceVsReference"]`: price / referencePrice (below 1 is under the usual price). */
  priceVsReference?: number;
  /** With `filters.channels` (and, when `fields` is set, `fields: ["offer"]`): the listing that matched, the first channel of your list the item is on, then the lowest price. Read it for the price and link of that channel: the item's own `price` and `url` may be another channel's. */
  offer?: CatalogOffer;
  /** With `fields: ["offers"]`: every listing of the item. */
  offers?: CatalogOffer[];
  brand?: string;
  category?: string;
  attributes?: Record<string, unknown>;
  available: boolean;
  stock?: number;
  owner?: string;
  locale?: string;
  updatedAt?: string;
  listedAt?: string;
  description?: string;
  condition?: CatalogItemCondition;
  conditionNote?: string;
  size?: string;
  sizeSystem?: string;
  color?: string[];
  material?: string[];
  department?: string;
  gender?: CatalogItemGender;
  /** With `fields=productKey`. */
  productKey?: string;
  /** The variation group of the item: a collapsing answer holds one member per group. */
  groupId?: string;
  /** Every image in display order (at most 10); the first is the primary image. */
  images?: string[];
  /** Width of the primary image in pixels. */
  imageWidth?: number;
  /** Height of the primary image in pixels. */
  imageHeight?: number;
  /** The item is served from this instant (ISO 8601). */
  availableFrom?: string;
  /** The item is served until this instant, exclusive (ISO 8601); `ending_soon` ranks by it. */
  availableUntil?: string;
  /** How the item is sold; absent for a fixed-price item. */
  kind?: "auction" | "drop" | "group_buy" | "show";
  /** The item's authenticity status; a `flagged` item is returned only with `filters.includeFlagged`. */
  authenticity?: "verified" | "unverified" | "flagged";
  /** 0 (safe) to 1 (risky), as stored on the item. */
  riskScore?: number;
  /** The status of the item's owner record, when it has one. */
  ownerStatus?: "active" | "paused" | "suspended";
  /** The owner's rating, 0 to 5. */
  ownerRating?: number;
}

/**
 * Attributes of `recommendation_shown` (RC-82). `recId` is the recId of the recommend answer; the
 * edge reads it as the vocabulary's `recommendation_id` (the snake_case names `recommendation_id`,
 * `item_ids` and `viewed_item_ids` are accepted too). Send `itemIds` in the order shown.
 * `viewedItemIds` is the part of the list that was at least half visible; a later
 * `recommendation_shown` with the same `recId` and only `viewedItemIds` adds the ones that came
 * into view afterwards.
 */
export interface RecommendationShownProps {
  recId: string;
  slot?: string;
  strategy?: string;
  variant?: string;
  itemIds?: string[];
  viewedItemIds?: string[];
  /** The sponsored items of the list (RC-69), kept out of `itemIds` so the report counts them as their own line. */
  sponsoredItemIds?: string[];
  /** The items of `itemIds` a slot's exposure rule added to explore (`exploration: true`, RC-55); the exposure report counts them as explored. */
  exploredItemIds?: string[];
  /** The `searchId` of the search that produced the list (RC-72). */
  searchId?: string;
  /** The catalog the props' item ids belong to (RC-28): from the answer's `catalog`; send it when two catalogs share ids. */
  catalog?: string;
  /** The answer's `signalLevel` (RC-60). */
  level?: SignalLevel;
}

/**
 * Attributes of `recommendation_clicked` (RC-82). `position` is the 0-based rank of the item in
 * the answer; when it is left out it is worked out from the shown list.
 */
export interface RecommendationClickedProps {
  recId: string;
  itemId: string;
  slot?: string;
  strategy?: string;
  variant?: string;
  position?: number;
  /** `true` when the item was a sponsored placement (RC-69). */
  sponsored?: boolean;
  /** The `searchId` of the search that produced the list (RC-72). */
  searchId?: string;
  /** The catalog the props' item ids belong to (RC-28): from the answer's `catalog`; send it when two catalogs share ids. */
  catalog?: string;
  /** The `reason.level` of the item (RC-60). */
  level?: SignalLevel;
}

/**
 * Attributes of `recommendation_dismissed` (RC-68): the person said "not interested". Scope `item`
 * (default) adds the item to their `not_interested` list, `brand` adds its brand to `hidden_brands`.
 * It needs no consent or purpose: it is the person's own choice.
 *
 * @since unreleased
 */
export interface RecommendationDismissedProps {
  recId: string;
  itemId: string;
  slot?: string;
  strategy?: string;
  variant?: string;
  scope?: "item" | "brand";
}

export interface RecommendResponse {
  recId: string;
  /** The level of the signal behind the first item (RC-60); absent for strategies with no co-signals. */
  signalLevel?: SignalLevel;
  /** Only with request `explain` or `whyNot`. */
  explain?: RecommendExplain;
  /** One entry per id of request `whyNot`. */
  whyNot?: RecommendWhyNot[];
  slot?: string;
  catalog: string;
  /**
   * `keep_order`: a re-rank found no signal. `blend`: a re-rank with `personalWeight`. `none`: the
   * subject is in a slot variant that shows nothing (a holdout): `items` is empty and `exposed` true.
   */
  strategy: RecommendStrategy | "keep_order" | "blend" | "none" | "mix";
  /** Paged answers: send it as `cursor` for the next items of the same list; absent on the last page. */
  nextCursor?: string;
  /** Blended answers: one entry per component, in request order. */
  mix?: RecommendMixServed[];
  /** The request's `searchId`. */
  searchId?: string;
  /** Query and re-rank modes: candidates kept after the filters, before `offset` and `limit`. */
  total?: number;
  /** `saved_search_matches`: send it as `since` for the next read; absent without consent. */
  nextSince?: string;
  requestedStrategy?: RecommendStrategy;
  fallback?:
    | "no_subject"
    | "no_consent"
    | "cold_start"
    | "unknown_item"
    | "engine_unavailable"
    | "empty_scope"
    | "empty_catalog"
    /** `for_query` found no item for the text: the non-personal chain answered. */
    | "no_match"
    /** `timeoutMs` ran out before the engine answered: the non-personal chain answered. */
    | "deadline"
    /** similar or for_you could not use the item-vector index (still building, over its memory cap); catalog fields ranked. */
    | "vector_unavailable"
    /** lookalike: fewer than 50 similar past visitors. popular was served. */
    | "insufficient_support"
    /** lookalike: the index is still building. popular was served. */
    | "index_building"
    /** lookalike: fewer than 50 eligible profiles yet (OP-35). popular was served. Treat a fallback you do not know as "no lookalike numbers". */
    | "waiting_for_data"
    /** lookalike: the property has no lookalike index. popular was served. */
    | "not_configured"
    /** `minItems` was not met: `items` is empty and `available` is how many were found. */
    | "below_min"
    /** The call failed (429, 5xx, timeout, network) and the SDK resolved an empty list: see `error`. */
    | "unavailable";
  /** `topUp`: how many items were added from the fallbacks. */
  toppedUp?: number;
  /** `fallback: "below_min"`: how many items were found. */
  available?: number;
  /** `bundle_with`: the owner every item is from and how full the bundle is. */
  bundle?: {
    owner: string;
    anchorCount: number;
    minItems: number;
    missing: number;
    available: number;
  };
  /** `"spend_cap"`: the org's spend cap is reached with `onCap: "non_personal"`: the answer read no profile and was not counted (OP-38). */
  reason?: "spend_cap";
  /** With `fallback: "unavailable"`: what failed. `status` 0 is a timeout (`timeout`) or a network error (`network_error`). */
  error?: { status: number; code: string };
  /** Present when `links` were asked for: when they stop working. */
  links?: { expiresAt: string };
  personalized: boolean;
  /** True when the answer was ranked for `request.simulate`: its `recId` starts `sim_`. */
  simulated?: boolean;
  /** The request's scope, echoed. */
  scope?: { owner: string };
  /** True when the request's `session` shaped the answer, with or without consent. */
  sessionApplied?: boolean;
  /** `session.persist`: the preference keys written, or why none were. */
  persisted?: { keys?: string[]; error?: string };
  /** The wearer the ranking used (PF-20) and how fresh its sizes are, 0..1. */
  wearer?: string;
  wearerConfidence?: number;
  /** `true` when the network's interests took part in the ranking (RC-Q9). */
  networkInterests?: boolean;
  /** With `filters.displayCurrency`: when the exchange rates behind `displayPrice` were last refreshed (RFC 3339). */
  fxAsOf?: string;
  /** Re-rank mode: candidates you sent that were left out, and why. */
  removed?: Array<{
    id: string;
    reason:
      | "seen"
      | "viewed"
      | "purchased"
      | "hidden"
      | "excluded"
      | "unavailable"
      | "unknown"
      | "diversity"
      | "avoided"
      | "over_budget"
      | "preference"
      | "not_live"
      | "owner_inactive"
      | "flagged"
      | "not_entitled"
      | "collapsed"
      | "fatigued"
      | "filtered";
  }>;
  /** `sponsored` sent (RC-69): how many candidates were eligible and placed, and why the others were dropped. */
  sponsored?: {
    requested: number;
    eligible: number;
    placed: number;
    dropped: Array<{
      id: string;
      reason: "unknown_item" | "filtered" | "hidden" | "below_relevance" | "no_position";
    }>;
  };
  /** What the slot's exposure rule did (RC-55): the owners or brands held back for their share, and how many items exploration added. Absent when the slot has no rule. */
  exposure?: { field: "owner" | "brand"; capped: string[]; explored: number };
  /** `similar` with `similarity.mustMatch`: the fields the anchor lacks, which filtered nothing (RC-61). */
  similarityIgnored?: string[];
  /** `fatigue_inactive`: `rules.fatigue` did nothing (no impression memory, no subject or no consent). */
  warnings?: Array<"fatigue_inactive">;
  flagKey?: string;
  variant?: string;
  exposed?: boolean;
  items: RecommendedItem[];
}
