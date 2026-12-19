/**
 * GET /v1/recommend for anonymous requests (RC-78): the query a request can be sent as, and the
 * client's small answer cache that honours the edge's `max-age` and revalidates with `If-None-Match`.
 */

/** The filters GET /v1/recommend reads; any other filter, and any non-scalar value, needs POST. */
const GET_FILTERS = [
  "categories",
  "brands",
  "owners",
  "priceMin",
  "priceMax",
  "currency",
  "locale",
  "inStock",
];

/** Answers kept per client (RC-78). */
export const RECOMMEND_CACHE_SIZE = 100;

/**
 * The query string of GET /v1/recommend for this request, or undefined when it must be a POST: it has
 * a subject, a context, candidates, seenIds, rules, weights, a purpose or personalWeight, a filter the
 * query has no name for, or a list value with a comma in it. Such a request is not the same for
 * everyone, or cannot be written as a query.
 */
export function recommendQuery(req: object): string | undefined {
  const {
    slot,
    catalog,
    strategy,
    itemId,
    segmentId,
    limit,
    fields,
    filters,
    ...rest
  } = req as Record<string, unknown> & { filters?: Record<string, unknown> };
  if (Object.values(rest).some((v) => v !== undefined)) return undefined;
  const q = new URLSearchParams();
  const set = (name: string, v: unknown): boolean => {
    if (v === undefined || v === null) return true;
    const list = Array.isArray(v) ? v : [v];
    if (list.some((x) => typeof x === "object" || String(x).includes(","))) return false;
    q.set(name, list.join(","));
    return true;
  };
  const plain = { slot, catalog, strategy, itemId, segmentId, limit, fields };
  for (const [name, v] of Object.entries(plain)) if (!set(name, v)) return undefined;
  for (const [name, v] of Object.entries(filters ?? {}))
    if (!GET_FILTERS.includes(name) || !set(name, v)) return undefined;
  return q.toString();
}

interface Entry<T> {
  etag: string | undefined;
  /** When the answer stops being fresh, in ms since the epoch. */
  freshUntil: number;
  body: T;
}

/** `max-age` of a Cache-Control header in seconds; 0 when absent, `no-store` or `no-cache`. */
export function maxAgeOf(cacheControl: string | null): number {
  if (!cacheControl || /\bno-(store|cache)\b/i.test(cacheControl)) return 0;
  const m = /\bmax-age=(\d+)/i.exec(cacheControl);
  return m ? Number(m[1]) : 0;
}

/** Least recently used answers by query string; an entry is fresh for the `max-age` the edge sent. */
export class RecommendCache<T> {
  readonly #m = new Map<string, Entry<T>>();
  constructor(readonly size = RECOMMEND_CACHE_SIZE) {}

  get(query: string): Entry<T> | undefined {
    const e = this.#m.get(query);
    if (e) {
      this.#m.delete(query); // most recently used last
      this.#m.set(query, e);
    }
    return e;
  }

  set(query: string, e: Entry<T>): void {
    this.#m.delete(query);
    this.#m.set(query, e);
    while (this.#m.size > this.size) this.#m.delete(this.#m.keys().next().value as string);
  }

  get length(): number {
    return this.#m.size;
  }
}
