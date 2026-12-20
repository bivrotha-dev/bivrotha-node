import type { Admin } from "./admin.js";

/** The query of a profile export (PF-110, PF-109): the walk, its filters and the sections. */
export interface ExportProfilesOptions {
  /** Walk by change: only profiles that changed after this time, oldest change first. */
  updatedAfter?: Date | string;
  /** Only the members of this audience (an audience id). */
  audience?: string;
  /** Sections of each document (default: all). */
  include?: string[];
  keys?: string[];
  purpose?: string;
  property?: string;
  /** `first_party` leaves values from the network out. */
  source?: "first_party" | "all";
  /** Only the traits of these signal classes. */
  class?: ("A" | "B" | "C")[];
  /** Documents per request, 1 to 200 (default 200). */
  pageSize?: number;
  /** Continue a walk from the `next` of an earlier page (pass the same filters). */
  cursor?: string;
}

/** A document of the export; in a walk by change, an erased profile is `{profileId, deleted, deletedAt}`. */
export type ExportedProfile = Record<string, unknown>;

interface ExportPage {
  profiles: ExportedProfile[];
  next: string | null;
  asOf: string;
}

/**
 * Every profile of a walk, page by page, following the cursors. It is async-iterable; when the walk
 * has ended `asOf` is the time to pass as the next run's `updatedAfter`, and `count` the documents
 * read. A walk by change reads a profile that changes while it runs again later, never skips it.
 */
export class ProfileExport implements AsyncIterable<ExportedProfile> {
  /** The upper bound of the walk; set by the first page. Pass it as the next `updatedAfter`. */
  asOf: string | null = null;
  /** Documents read so far. */
  count = 0;
  /** True once the last page was read. */
  done = false;
  /** The cursor of the next page, for a caller that stops early and resumes later. */
  next: string | null;

  constructor(
    private readonly admin: Pick<Admin, "request">,
    private readonly q: ExportProfilesOptions,
  ) {
    this.next = q.cursor ?? null;
    const n = q.pageSize;
    if (n !== undefined && !(Number.isInteger(n) && n >= 1 && n <= 200))
      throw new RangeError("pageSize must be an integer from 1 to 200");
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<ExportedProfile> {
    const { q } = this;
    const t = q.updatedAfter === undefined ? undefined : new Date(q.updatedAfter);
    if (t && Number.isNaN(t.getTime())) throw new RangeError("updatedAfter is not a time");
    const at = t?.toISOString();
    for (;;) {
      const page = await this.admin.request<ExportPage>("GET", "/profiles/export", {
        query: {
          updatedAfter: at,
          audience: q.audience,
          include: q.include?.join(","),
          keys: q.keys?.join(","),
          purpose: q.purpose,
          property: q.property,
          source: q.source,
          class: q.class?.join(","),
          cursor: this.next ?? undefined,
          limit: q.pageSize ?? 200,
        },
      });
      this.asOf = page.asOf;
      // before yielding: a caller that stops inside the page still resumes after it
      this.next = page.next;
      this.done = !page.next;
      for (const d of page.profiles) {
        this.count++;
        yield d;
      }
      if (this.done) return;
    }
  }
}

/**
 * `admin.profiles.exportProfiles({updatedAfter, audience, include})`: an async iterator over the
 * profiles of GET /profiles/export that follows the cursors.
 */
export const exportProfiles = (admin: Pick<Admin, "request">, q: ExportProfilesOptions = {}) =>
  new ProfileExport(admin, q);
