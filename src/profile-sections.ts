// Profile sections and their options (PF-5, PF-6, PF-27): the section names the API accepts, the
// per-section options as query parameters, and the group list filters. The names mirror
// data/profile-sections.json; profile-sections.test.ts fails when they drift apart.

/** The sections of a profile document. `audience` and `audiences` are accepted as `segments`. */
export type ProfileSection =
  | "traits"
  | "preferences"
  | "interests"
  | "segments"
  | "predictions"
  | "flags"
  | "consent"
  | "activity"
  | "identities"
  | "computed"
  | "groups"
  | "behavior"
  | "milestones"
  | "automation"
  | "aspects"
  | "affinities"
  | "state"
  | "freshness"
  | "follows"
  | "risk_flags"
  | "relations"
  | "completeness"
  | "value"
  | "referral";
export const PROFILE_SECTIONS: readonly ProfileSection[] = [
  "traits",
  "preferences",
  "interests",
  "segments",
  "predictions",
  "flags",
  "consent",
  "activity",
  "identities",
  "computed",
  "groups",
  "behavior",
  "milestones",
  "automation",
  "aspects",
  "affinities",
  "state",
  "freshness",
  "completeness",
  "follows",
  "risk_flags",
  "relations",
  "value",
  "referral",
];

/** What the API caps: a bigger value is a 400 naming the field, so the SDK refuses it first. */
export const PROFILE_LIMITS = {
  interestsLimit: { min: 1, max: 500, default: 50 },
  interestsPrefixes: 10,
  interestsPrefixLength: 256,
  lastEventsLimit: { min: 0, max: 50, default: 10 },
  keys: 50,
  keyLength: 256,
  explainBatch: 25,
  batch: 100,
  groupTraitFilters: 3,
} as const;

/** Options of the `interests` section. */
export interface InterestOptions {
  /** At most this many, strongest first. 1..500, default 50. */
  limit?: number;
  /** Only interests scoring at least this. 0..1. */
  minScore?: number;
  /** Only interests whose node starts with one of these, e.g. `["private/brand/"]`. At most 10. */
  prefix?: string[];
}

/** Options of the `lastEvents` list in the `activity` section. */
export interface LastEventsOptions {
  /** 0..50, default 10. */
  limit?: number;
}

/** The section options of a profile read. */
export interface SectionOptions {
  /**
   * `"merged"` (default) reads the person as one profile; `"property"` reads only what the
   * credential's own property's events built. Audiences, consent and flags do not change.
   */
  scope?: "merged" | "property";
  /**
   * Read each trait as one property holds it (EV-76): `"self"` for the credential's property, or a
   * property id. A trait that property never wrote shows the org-wide value; each trait says which
   * property its value came from in `propertyId`. Naming another property of the org (a uuid) with a
   * server credential also reads the person as that property sees it, in place of the credential's
   * own (MK-5). A browser credential reads only its own property.
   * @since unreleased
   */
  property?: string;
  /** Which interests `interests` lists: `"buy"` (default), `"sell"`, `"source"` or `"all"` (MK-6). */
  interestContext?: "buy" | "sell" | "source" | "all";
  interests?: InterestOptions;
  lastEvents?: LastEventsOptions;
  /**
   * A number 0..1 (PF-121): leave out every trait, aspect, preference, interest and affinity held
   * below this confidence now, after decay. A stated value is 1 and never decays. The document echoes it.
   */
  minConfidence?: number;
}

/**
 * The `freshness` section (ask for it with `include: ["freshness"]`; PF-8): when each part of the
 * document was last computed and when the engine's next scheduled runs are due. ISO times; null
 * when not known (no stored state, no job has run yet, or the read was denied).
 */
export interface ProfileFreshness {
  /** The profile state's last write: the person's last processed event. */
  traits: string | null;
  interests: string | null;
  computed: string | null;
  /** The moment of the read: interest scores and aspect confidence are decayed to it. */
  interestsDecayedAt: string;
  preferences: string | null;
  segments: { computedAt: string | null; nextRunAt: string | null };
  predictions: {
    scoredAt: string | null;
    nextRunAt: string | null;
    /** Every active model; `scoredAt` null means it has not scored yet. */
    models: Record<string, { scoredAt: string | null; trainedAt: string | null }>;
  };
  lookalikes: { scoredAt: string | null; nextRunAt: string | null };
}

/** Which lists of a profile document were cut to their cap. Present only when one was. */
export interface ProfileTruncated {
  /** The total that matched before the cut. */
  interests?: number;
  identities?: number;
  groups?: number;
}

/** One entry of the `groups` section: the groups the person is in, found under any of their ids. */
export interface ProfileGroup {
  groupId: string;
  kind: string | null;
  role: string | null;
  since: string | null;
}

/** How an aspect value is known. */
export type AspectSource =
  | "declared"
  | "observed"
  | "derived"
  | "implied"
  | "inferred"
  | "third_party"
  | "system";

/** One value of the `aspects` section (`include: ["aspects"]` or `keys: ["aspect.apparel.*"]`). */
export interface ProfileAspect {
  value: unknown;
  source: AspectSource;
  method: "declared" | "observed" | "inferred";
  basis: "stated" | "observed" | "derived" | "implied" | null;
  /** 0..1 now: an observed value halves every `halfLifeDays`; a stated one never decays. */
  confidence: number;
  observedAt: string | null;
  halfLifeDays: number | null;
  /** When an observed value falls under 0.05 and is removed; null when it does not expire. */
  expiresAt: string | null;
  /** The aspects a derived or implied value was computed from. */
  from?: string[];
  /** Only with `explain`: why the value is there. */
  explain?: Record<string, unknown>;
  /** The org's label for the aspect, else the standard one (PF-122). */
  label?: string;
  /** The aspect's domain, such as `apparel`. */
  domain?: string;
  /** True on an aspect the person asked us not to hold or infer: `value` is null (PF-122). */
  unknown?: boolean;
}

/** One entry of the `affinities` section: an aspect the person probably has, and why. */
export interface ProfileAffinity {
  /** 0..1. */
  score: number;
  /** The aspects the person holds that lead to it. */
  via: string[];
  /** The relation type that carries most of the score; null when `via` is empty. */
  relation: string | null;
}

/** Group list filters (GET /v1/profiles/groups/list). */
export interface GroupListFilter {
  /** Only groups of these kinds. */
  kind?: string | string[];
  /** Only the groups directly under this group (EV-93). */
  parent?: string;
  /** Only the groups this person is in, under any of their ids. */
  member?: string;
  /** With `member`: only memberships in this role. */
  role?: string;
  /** Group traits that must equal these values. At most 3. A list means any of them. */
  traits?: Record<string, string | number | boolean | (string | number | boolean)[]>;
}

const fail = (m: string): never => {
  throw new RangeError(m);
};

function intIn(name: string, v: number, lo: number, hi: number): string {
  if (!Number.isInteger(v) || v < lo || v > hi) fail(`${name} is an integer ${lo}..${hi}`);
  return String(v);
}

/** The section options as the `interests.limit`, `interests.minScore`, ... query parameters. */
export function sectionOptionParams(o: SectionOptions = {}): [string, string][] {
  const out: [string, string][] = [];
  if (o.scope !== undefined) {
    if (o.scope !== "merged" && o.scope !== "property") fail('scope is "merged" or "property"');
    out.push(["scope", o.scope]);
  }
  if (o.property !== undefined) {
    if (
      typeof o.property !== "string" ||
      (o.property !== "self" &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(o.property))
    )
      fail('property is "self" or a property id (uuid)');
    out.push(["property", o.property]);
  }
  if (o.interestContext !== undefined) {
    if (!["buy", "sell", "source", "all"].includes(o.interestContext))
      fail('interestContext is "buy", "sell", "source" or "all"');
    out.push(["interestContext", o.interestContext]);
  }
  if (o.minConfidence !== undefined) {
    if (!(o.minConfidence >= 0 && o.minConfidence <= 1)) fail("minConfidence is a number 0..1");
    out.push(["minConfidence", String(o.minConfidence)]);
  }
  const i = o.interests;
  if (i?.limit !== undefined) {
    const l = PROFILE_LIMITS.interestsLimit;
    out.push(["interests.limit", intIn("interests.limit", i.limit, l.min, l.max)]);
  }
  if (i?.minScore !== undefined) {
    if (!(i.minScore >= 0 && i.minScore <= 1)) fail("interests.minScore is a number 0..1");
    out.push(["interests.minScore", String(i.minScore)]);
  }
  if (i?.prefix?.length) {
    if (i.prefix.length > PROFILE_LIMITS.interestsPrefixes)
      fail(`interests.prefix takes at most ${PROFILE_LIMITS.interestsPrefixes} prefixes`);
    for (const p of i.prefix) {
      if (!p || p.includes(",") || p.length > PROFILE_LIMITS.interestsPrefixLength)
        fail("interests.prefix entries are 1..256 characters and hold no comma");
    }
    out.push(["interests.prefix", i.prefix.join(",")]);
  }
  if (o.lastEvents?.limit !== undefined) {
    const l = PROFILE_LIMITS.lastEventsLimit;
    out.push(["lastEvents.limit", intIn("lastEvents.limit", o.lastEvents.limit, l.min, l.max)]);
  }
  return out;
}

/** Checks `include` against the registry and `keys` against the caps; returns them as comma lists. */
export function sectionSelection(
  include?: readonly string[],
  keys?: readonly string[],
): { include?: string; keys?: string } {
  const out: { include?: string; keys?: string } = {};
  if (include?.length) {
    for (const s of include) {
      // `computed.meta` (PF-89) is `computed` plus `computedMeta`, a token beside the sections
      const known =
        (PROFILE_SECTIONS as readonly string[]).includes(s) ||
        /^audiences?$/.test(s) ||
        s === "computed.meta";
      if (!known) fail(`unknown section "${s}"; valid sections: ${PROFILE_SECTIONS.join(", ")}`);
    }
    out.include = include.join(",");
  }
  if (keys?.length) {
    if (keys.length > PROFILE_LIMITS.keys)
      fail(`keys takes at most ${PROFILE_LIMITS.keys} entries`);
    for (const k of keys) {
      if (!k || k.includes(",") || k.length > PROFILE_LIMITS.keyLength)
        fail("keys entries are 1..256 characters and hold no comma");
    }
    out.keys = keys.join(",");
  }
  return out;
}

/** The query of a group list call: filters as the API names them. */
export function groupListQuery(f: GroupListFilter & { limit?: number; cursor?: string } = {}) {
  const q = new URLSearchParams();
  if (f.kind !== undefined) q.set("kind", Array.isArray(f.kind) ? f.kind.join(",") : f.kind);
  if (f.parent) q.set("parent", f.parent);
  if (f.member) q.set("member", f.member);
  if (f.role) {
    if (!f.member) fail("role needs member");
    q.set("role", f.role);
  }
  const traits = Object.entries(f.traits ?? {});
  if (traits.length > PROFILE_LIMITS.groupTraitFilters)
    fail(`traits takes at most ${PROFILE_LIMITS.groupTraitFilters} filters`);
  for (const [k, v] of traits)
    q.set(`filter[trait.${k}]`, Array.isArray(v) ? v.map(String).join(",") : String(v));
  if (f.limit !== undefined) q.set("limit", intIn("limit", f.limit, 1, 1000));
  if (f.cursor) q.set("cursor", f.cursor);
  return q;
}

/** The share of a completeness set the person has an answer for, by set name (PF-120): `{ sizing: 0.6 }`. */
export type ProfileCompleteness = Record<string, number>;

/** One aspect worth asking next (PF-119). */
export interface NextQuestion {
  key: string;
  domain: string;
  label: string;
  type: string;
  /** The allowed answers of an enum aspect; null for the other types. */
  values: string[] | null;
  /** What the answer would add to the profile; larger asks first. */
  score: number;
  /** The aspects the answer would help fill in, strongest first (at most 5). */
  unlocks: string[];
  reason: "unknown" | "low_confidence";
}

/** What `nextQuestions` returns. `consent: "missing"` answers no questions: nothing may be asked yet. */
export interface NextQuestions {
  subject: string;
  known: boolean;
  consent: "stored" | "assumed" | "missing";
  questions: NextQuestion[];
}

/** Options of `nextQuestions`. */
export interface NextQuestionsOptions {
  /** Only aspects of these domains. */
  domain?: string | string[];
  /** Only aspects of this completeness set (a computed trait with agg completeness). */
  set?: string;
  /** Aspect keys to leave out: the ones just asked. At most 100. */
  exclude?: string[];
  /** 1..20, default 3. */
  limit?: number;
  /** Consent purposes to assume instead of the stored receipt, for asking before consent is stored. */
  purposes?: string[];
}

/** The query of GET /v1/profiles/{subject}/next-questions; throws a RangeError on a bad value. */
export function nextQuestionsParams(o: NextQuestionsOptions = {}): [string, string][] {
  const out: [string, string][] = [];
  const list = (name: string, v: string | string[], max: number) => {
    const a = Array.isArray(v) ? v : [v];
    if (a.length > max || a.some((x) => !x || x.includes(",")))
      fail(`${name} takes 1..${max} names, no comma`);
    out.push([name, a.join(",")]);
  };
  if (o.domain !== undefined) list("domain", o.domain, 50);
  if (o.set !== undefined) out.push(["set", o.set]);
  if (o.exclude?.length) list("exclude", o.exclude, 100);
  if (o.limit !== undefined) out.push(["limit", intIn("limit", o.limit, 1, 20)]);
  if (o.purposes?.length) list("purposes", o.purposes, 20);
  return out;
}
