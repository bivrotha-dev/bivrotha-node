// The one client contract of the JS SDKs (DX-44): `@bivrotha/sdk` (browser), `@bivrotha/react-native`
// and `@bivrotha/node` (`client()`) all satisfy it, so a hook, a store or a helper written against
// `BivrothaClient` runs on any of them. Types only, no imports: `node tools/sdk-surface.mjs` copies
// this file to sdk/js/src/core/client.gen.ts, sdk/react-native/src/client.gen.ts and
// sdk/node/src/client.gen.ts, so no package depends on another. Edit it here, never in a copy
// (`node tools/sdk-surface.mjs --check` fails when a copy is stale).
// biome-ignore-all lint/suspicious/noConfusingVoidType: a client answers at once or with a promise, and a flush may report nothing

/** The purposes a person can consent to, by their short names. */
export type Purpose =
  | "personalization"
  | "analytics"
  | "advertising"
  | "recommendations"
  | "measurement"
  | "research"
  | "security"
  | "clean_room"
  | "messaging";

export type ConsentStatus = "granted" | "denied" | "unknown";

export type Attrs = Record<string, unknown>;
export type EventMap = Record<string, Attrs>;
export type AnyEvents = EventMap;

/** Per-call options of `track` every client takes; each SDK accepts more of its own. */
export interface TrackOptions {
  dedupeKey?: string;
  surface?: string;
  schemaVersion?: number;
  groupId?: string;
}

/** `track` checked against the event map; attributes are optional when all fields are. */
export type TrackFn<E extends EventMap> = <K extends keyof E & string>(
  name: K,
  ...rest: Partial<E[K]> extends E[K]
    ? [attrs?: E[K], opts?: TrackOptions]
    : [attrs: E[K], opts?: TrackOptions]
) => void | Promise<void>;

/** Options of a flag read that every client takes. */
export interface ClientFlagOptions {
  segments?: string[];
  traits?: Attrs;
}

/** One ranked item of a recommendation answer. */
export interface RecItem {
  id: string;
  score?: number;
}

/** What `recommend` takes in every client: rank these candidates for this person. */
export interface RecommendOpts {
  candidateIds?: string[];
  limit?: number;
  seenIds?: string[];
  surface?: string;
}

/** What `on` delivers, by event. */
export interface ClientEvents {
  consent: Partial<Record<Purpose, ConsentStatus>>;
  flags: Record<string, string>;
  profile: Record<string, unknown>;
}

/** What `flush` resolves with in every client (a client may add fields). */
export interface FlushCounts {
  sent: number;
  pending: number;
}

export interface BivrothaClient<E extends EventMap = AnyEvents> {
  track: TrackFn<E>;
  identify(ids: { accountId: string }, traits?: Attrs): void | Promise<void>;
  alias(previousId: string): void | Promise<void>;
  group(groupId: string, traits?: Attrs): void | Promise<void>;
  /** Variant of a flag; `fallback` (default "control") until known and without personalization consent. */
  flag(key: string, o?: ClientFlagOptions & { fallback?: string }): Promise<string>;
  /** Typed flag value; `fallback` without personalization consent, for an unknown flag or another type. */
  flagValue<T>(key: string, fallback: T, o?: ClientFlagOptions): Promise<T>;
  /** Profile features matching glob patterns; {} without personalization consent. */
  features(patterns: string[]): Promise<Record<string, unknown>>;
  /** Ranks candidate items for this person; [] without personalization consent. */
  recommend(o: RecommendOpts): Promise<RecItem[]>;
  /**
   * Grants exactly these purposes and denies the rest (`[]` denies all). The browser applies it
   * when it uses the built-in manual gate (no `consent` option); a CMP gate owns the choice there.
   */
  setConsent(purposes: readonly Purpose[]): void | Promise<void>;
  /** The answer per purpose; a purpose this client cannot answer for is absent. */
  consentState(): Partial<Record<Purpose, ConsentStatus>>;
  /** Subscribes to live changes; returns the unsubscriber. */
  on<K extends keyof ClientEvents>(event: K, fn: (value: ClientEvents[K]) => void): () => void;
  flush(): Promise<FlushCounts | void>;
  reset(): void | Promise<void>;
  /** Screen views; React Native implements it. */
  screen?(name: string, attrs?: Attrs): void | Promise<void>;
}
