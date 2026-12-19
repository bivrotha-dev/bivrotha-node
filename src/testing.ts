/**
 * Test kit (NODE-12): `import { createTestClient } from "@bivrotha/node/testing"`.
 * An in-memory edge that records every envelope and answers reads, plus assertion helpers.
 */

import { readFileSync } from "node:fs";
import type { Flag } from "./flags.js";
import {
  type BatchOptions,
  Bivrotha,
  type ClientOptions,
  type Envelope,
  type EventMap,
  type Props,
  type Subject,
} from "./index.js";
import { ROUTES } from "./routes.gen.js";

/**
 * A recorded fixture (DX-96): `bivrotha events record --subject u --out fixtures.json`, or
 * GET /api/v1/debug/fixture. Scrubbed by the server unless it was recorded with --no-scrub.
 */
export interface RecordedFixture {
  version: 1;
  recordedAt: string;
  subject: string;
  events: {
    eventName: string;
    occurredAt: string;
    eventId?: string;
    subject?: Subject;
    attributes?: Props;
  }[];
  profile: Props | null;
  flags: Flag[];
  segments: string[];
  recommendations: { slot: string; items: unknown[] }[];
}

/** Reads a recorded fixture from a file, or checks one you already parsed. */
export function loadFixture(source: string | RecordedFixture): RecordedFixture {
  const f: unknown =
    typeof source === "string" ? JSON.parse(readFileSync(source, "utf8")) : source;
  const o = f as Partial<RecordedFixture> | null;
  if (!o || o.version !== 1 || typeof o.recordedAt !== "string" || !Array.isArray(o.events))
    throw new Error("not a recorded fixture: version 1, recordedAt and events are required");
  return { profile: null, flags: [], segments: [], recommendations: [], ...o } as RecordedFixture;
}

/**
 * Sends the fixture's events, oldest first, with their recorded ids and times, as one batch. Pair
 * it with `edge.load(fixture)`; the client's consent still decides which purposes go out.
 */
export async function replay(
  client: Pick<Bivrotha, "batch">,
  fixture: RecordedFixture,
  opts?: BatchOptions,
): Promise<number> {
  return client.batch(
    fixture.events.map((e) => ({
      event: e.eventName,
      props: e.attributes ?? {},
      subject: e.subject ?? {},
      options: {
        ...(e.eventId ? { eventId: e.eventId } : {}),
        occurredAt: e.occurredAt,
      },
    })),
    opts,
  );
}

export interface MemoryEdge {
  /** Every event envelope received, in order (events, batch, identify, traits). */
  readonly events: Envelope[];
  /** Every request: method, path, parsed body and headers (names lower-cased). */
  readonly requests: {
    method: string;
    path: string;
    body: unknown;
    headers: Record<string, string>;
  }[];
  /** Serve these from GET /v1/flags. */
  flags: Flag[];
  /** Serve this from GET /v1/profiles/{subject}. */
  profiles: Record<string, Props>;
  /** Segment id to member subjects. */
  segments: Record<string, string[]>;
  /** Slot to the items POST /v1/recommend answers with. */
  recommendations: Record<string, unknown[]>;
  /**
   * Serves a recorded fixture: its flags, its profile under `fixture.subject`, its audiences
   * (`segments[id]` gets the subject) and what each slot recommends. Adds to what is there.
   */
  load(fixture: RecordedFixture): MemoryEdge;
  /** Make the next n requests fail with this status. */
  failNext(status: number, n?: number): void;
  reset(): void;
  fetch: typeof fetch;
}

export function memoryEdge(): MemoryEdge {
  const failures: number[] = [];
  let minted = 0;
  const edge: MemoryEdge = {
    events: [],
    requests: [],
    flags: [],
    profiles: {},
    segments: {},
    recommendations: {},
    load(fixture) {
      const f = loadFixture(fixture);
      edge.flags = [...edge.flags.filter((x) => !f.flags.some((n) => n.key === x.key)), ...f.flags];
      if (f.profile) edge.profiles[f.subject] = f.profile;
      for (const id of f.segments) edge.segments[id] = [...(edge.segments[id] ?? []), f.subject];
      for (const r of f.recommendations) edge.recommendations[r.slot] = r.items;
      return edge;
    },
    failNext(status, n = 1) {
      for (let i = 0; i < n; i++) failures.push(status);
    },
    reset() {
      edge.events.length = 0;
      edge.requests.length = 0;
      failures.length = 0;
    },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      const headers = Object.fromEntries(
        [...new Headers(init?.headers).entries()].map(([k, v]) => [k.toLowerCase(), v]),
      );
      edge.requests.push({ method, path: url.pathname + url.search, body, headers });
      // like the edge: the caller's X-Request-Id is kept, else one is minted, and it is echoed
      const rid = headers["x-request-id"] ?? `mem-${++minted}`;
      const res = await answer(method, url, body);
      res.headers.set("x-request-id", rid);
      return res;
    },
  };
  const answer = async (method: string, url: URL, body: unknown): Promise<Response> => {
    const fail = failures.shift();
    if (fail) return json({ error: `http_${fail}`, message: "injected failure" }, fail);
    const p = url.pathname;
    if (
      method === "POST" &&
      (p === ROUTES.events || p === ROUTES.identify || p === ROUTES.traits)
    ) {
      edge.events.push(body as Envelope);
      return json({ accepted: 1 }, 202);
    }
    if (method === "POST" && p === ROUTES.batch) {
      const evs = (body as { events: Envelope[] }).events;
      edge.events.push(...evs);
      return json({ accepted: evs.length }, 202);
    }
    if (p === ROUTES.flags) return json({ flags: edge.flags });
    if (p === ROUTES.sdkConfig) return json({ error: "not_found" }, 404);
    let m = p.match(/^\/v1\/segments\/([^/]+)\/membership\/([^/]+)$/);
    if (m) {
      const member = !!edge.segments[decodeURIComponent(m[1] ?? "")]?.includes(
        decodeURIComponent(m[2] ?? ""),
      );
      return json({ member });
    }
    m = p.match(/^\/v1\/profiles\/([^/]+)$/);
    if (m) {
      const prof = edge.profiles[decodeURIComponent(m[1] ?? "")];
      return json(prof ? { known: true, ...prof } : { known: false });
    }
    if (p === ROUTES.recommend) {
      const slot = (body as { slot?: string } | undefined)?.slot ?? "";
      return json({ items: edge.recommendations[slot] ?? [] });
    }
    return json({ ok: true });
  };
  return edge;
}

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

export interface TestClient<E extends EventMap> {
  client: Bivrotha<E>;
  edge: MemoryEdge;
  /** Flushes, then the envelopes named `event` (optionally matching props). */
  tracked(event: string, props?: Props): Promise<Envelope[]>;
  /** Flushes, then throws unless `event` was sent (with props that include `props`). */
  expectTracked(event: string, props?: Props): Promise<Envelope>;
  /** Flushes, then throws if `event` was sent. */
  expectNotTracked(event: string): Promise<void>;
}

const includes = (a: Props, b: Props): boolean =>
  Object.entries(b).every(([k, v]) => JSON.stringify(a[k]) === JSON.stringify(v));

/** A client wired to an in-memory edge, consented to every purpose unless `consent` says otherwise. */
export function createTestClient<E extends EventMap = EventMap>(
  o: Partial<ClientOptions> = {},
): TestClient<E> {
  const edge = memoryEdge();
  const client = new Bivrotha<E>({
    baseUrl: "https://edge.test",
    apiKey: "test",
    consent: ["analytics", "personalization", "advertising", "recommendations"],
    remoteConfig: false,
    sleep: async () => {},
    validate: "throw",
    ...o,
    fetch: edge.fetch,
  });
  const tracked = async (event: string, props?: Props) => {
    await client.flush();
    return edge.events.filter(
      (e) => e.eventName === event && (!props || includes(e.attributes, props)),
    );
  };
  return {
    client,
    edge,
    tracked,
    async expectTracked(event, props) {
      const [hit] = await tracked(event, props);
      if (!hit) {
        const names = edge.events.map((e) => e.eventName).join(", ") || "none";
        throw new Error(
          `expected "${event}"${props ? ` with ${JSON.stringify(props)}` : ""} to be tracked; sent: ${names}`,
        );
      }
      return hit;
    },
    async expectNotTracked(event) {
      if ((await tracked(event)).length) throw new Error(`expected "${event}" not to be tracked`);
    },
  };
}
