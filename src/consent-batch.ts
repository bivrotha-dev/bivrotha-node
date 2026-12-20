/**
 * Bulk consent write and read (CS-20): the chunking helper behind `consent.setBatch(rows)` and
 * `consent.lookup(subjects)`. Any iterable of rows is split into requests of at most 1,000 rows
 * (the edge's limit); a row the edge refused for a reason that goes away (the queue was down, the
 * rate limit) is sent again, up to `retries` more times, and every other refusal is returned with
 * the row's position in the iterable, never thrown. Sending a row again is safe: a row with the same
 * `id` (or the same subject, time and answer) is the same change.
 */

/** Rows of one POST /v1/consent/batch, and subjects of one POST /v1/consent/lookup. */
export const CONSENT_CHUNK = 1000;

/** One answer to record; the same checks as `consent.set`, plus the time the person gave it. */
export interface ConsentBatchRow {
  /** The id events carry: a bare id, `account:<id>` or `anon:<id>`. */
  subject: string;
  /** Purposes the person agreed to. */
  grant?: readonly string[];
  /** Purposes the person refused. */
  deny?: readonly string[];
  /** The same as grant and deny, as `{ purpose: boolean }`. */
  purposes?: Readonly<Record<string, boolean>>;
  noticeVersion?: string;
  /** Where the person answered: a country (`FR`) or a country and subdivision (`CA-QC`). */
  region?: string;
  bannerVariant?: string;
  /** When the person answered: not in the future, at most ten years back. Default: now. */
  collectedAt?: string | Date;
  /** `import` (default) or `api`. */
  source?: "import" | "api";
  scope?: "org" | "property";
  method?: "banner" | "settings" | "signup_form" | "import" | "api";
  locale?: string;
  noticeHash?: string;
  noticeText?: string;
  /** Your id of the row (at most 128 characters): the same id sent again writes nothing twice. */
  id?: string;
}

/** What became of one row. `index` is the row's position in the iterable you gave. */
export interface ConsentBatchRowResult {
  index: number;
  subject?: string;
  status: "accepted" | "rejected";
  changeId?: string;
  /** Why a row was refused (`invalid_request`, `queue_unavailable`, ...). */
  code?: string;
  fields?: { path: string; rule: string; message: string }[];
}

export interface ConsentBatchResult {
  accepted: number;
  rejected: number;
  rows: ConsentBatchRowResult[];
}

/** One person of a lookup. */
export interface ConsentLookupResult {
  subject: string;
  found: boolean;
  purposes: string[];
  denied: string[];
  state: Record<string, { value: string; at?: string | null; source?: string | null }>;
}

/** Codes of a refusal that goes away by itself: the row is sent again. */
export const RETRYABLE_ROW_CODES: ReadonlySet<string> = new Set([
  "queue_unavailable",
  "rate_limited",
]);

const wire = (r: ConsentBatchRow) => ({
  ...r,
  ...(r.collectedAt instanceof Date ? { collectedAt: r.collectedAt.toISOString() } : {}),
});

export interface ConsentBatchOptions {
  /** Rows per request; at most 1,000 (default 1,000). */
  chunkSize?: number;
  /** Times a row that was refused for a reason that goes away is sent again (default 3). */
  retries?: number;
  /** Called after each request with the rows done so far. */
  onProgress?: (p: { sent: number; accepted: number; rejected: number }) => void;
}

/** Splits an iterable into arrays of at most `size`. */
export async function* chunks<T>(
  items: Iterable<T> | AsyncIterable<T>,
  size = CONSENT_CHUNK,
): AsyncGenerator<T[]> {
  const n = Math.min(Math.max(1, Math.floor(size)), CONSENT_CHUNK);
  let buf: T[] = [];
  for await (const x of items) {
    buf.push(x);
    if (buf.length === n) {
      yield buf;
      buf = [];
    }
  }
  if (buf.length) yield buf;
}

/**
 * Writes `rows` through `post` (one request: the rows in, the edge's answer out, its `index` counted
 * from 0 within the request) in chunks of at most 1,000 and puts the answers together. `pause` waits
 * before a row is sent again.
 */
export async function sendConsentBatch(
  rows: Iterable<ConsentBatchRow> | AsyncIterable<ConsentBatchRow>,
  post: (rows: ReturnType<typeof wire>[]) => Promise<ConsentBatchResult>,
  pause: (ms: number) => Promise<void>,
  o: ConsentBatchOptions = {},
): Promise<ConsentBatchResult> {
  const retries = o.retries ?? 3;
  const out: ConsentBatchResult = { accepted: 0, rejected: 0, rows: [] };
  let base = 0;
  for await (const chunk of chunks(rows, o.chunkSize)) {
    let todo = chunk.map((row, i) => ({ row, at: base + i }));
    for (let attempt = 0; todo.length; attempt++) {
      const answer = await post(todo.map((t) => wire(t.row)));
      const again: typeof todo = [];
      for (const r of answer.rows) {
        const t = todo[r.index];
        if (!t) continue;
        if (r.status === "rejected" && RETRYABLE_ROW_CODES.has(r.code ?? "") && attempt < retries) {
          again.push(t);
          continue;
        }
        out.rows.push({ ...r, index: t.at });
        if (r.status === "accepted") out.accepted++;
        else out.rejected++;
      }
      todo = again;
      if (todo.length) await pause(1000 * 2 ** attempt);
    }
    base += chunk.length;
    o.onProgress?.({ sent: base, accepted: out.accepted, rejected: out.rejected });
  }
  out.rows.sort((a, b) => a.index - b.index);
  return out;
}

/** Reads `subjects` through `post` in chunks of at most 1,000; the results come back in the order asked. */
export async function lookupConsentChunked(
  subjects: Iterable<string> | AsyncIterable<string>,
  post: (subjects: string[]) => Promise<ConsentLookupResult[]>,
  size = CONSENT_CHUNK,
): Promise<ConsentLookupResult[]> {
  const out: ConsentLookupResult[] = [];
  for await (const chunk of chunks(subjects, size)) out.push(...(await post(chunk)));
  return out;
}
