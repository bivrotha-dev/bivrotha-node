/** Local flag evaluation (NODE-11, FLG-6). Mirrors engine/crates/experiment and sdk/js flags. */

export interface Variant {
  key: string;
  weight: number;
  /** Optional typed payload (FLG-5). */
  value?: unknown;
}
export interface Flag {
  key: string;
  enabled: boolean;
  default_variant: string;
  variants: Variant[];
  audience?: string | null;
  rollout_pct?: number;
}
export interface Decision {
  key: string;
  variant: string;
  value?: unknown;
  /** True when the subject was bucketed into a variant (an exposure worth logging). */
  exposure: boolean;
  reason: "evaluated" | "default" | "no_consent" | "no_subject" | "disabled" | "audience" | "rollout" | "unknown_flag";
}

const MASK = (1n << 64n) - 1n;
const enc = new TextEncoder();

/** FNV-1a 64 over salt, flag and subject, each followed by 0xff; in [0, 1). */
export function bucket(salt: string, flag: string, subject: string): number {
  let h = 0xcbf29ce484222325n;
  for (const p of [salt, flag, subject]) {
    for (const b of [...enc.encode(p), 0xff]) h = ((h ^ BigInt(b)) * 0x100000001b3n) & MASK;
  }
  return Number(h >> 11n) / 2 ** 53;
}

export function evaluate(
  flag: Flag,
  subject: string | undefined,
  personalization: boolean,
  segments: readonly string[] = [],
): Decision {
  const def = (reason: Decision["reason"]): Decision => {
    const v = flag.variants.find((x) => x.key === flag.default_variant);
    return { key: flag.key, variant: flag.default_variant, value: v?.value, exposure: false, reason };
  };
  if (!personalization) return def("no_consent");
  if (!subject) return def("no_subject");
  const total = flag.variants.reduce((s, v) => s + v.weight, 0);
  if (!flag.enabled || total === 0) return def("disabled");
  if (flag.audience && !segments.includes(flag.audience)) return def("audience");
  const pct = Math.min(100, Math.max(0, flag.rollout_pct ?? 100));
  if (bucket("rollout", flag.key, subject) * 100 >= pct) return def("rollout");
  let at = bucket("variant", flag.key, subject) * total;
  for (const v of flag.variants) {
    if (at < v.weight) return { key: flag.key, variant: v.key, value: v.value, exposure: true, reason: "evaluated" };
    at -= v.weight;
  }
  return def("default");
}

export interface FlagStoreOptions {
  /** Fetches the flags document; resolves `{flags}`. */
  load(signal?: AbortSignal): Promise<{ flags?: Flag[] }>;
  /** Opens the change stream; resolves a Response whose body is text/event-stream. Optional. */
  stream?: (signal: AbortSignal) => Promise<Response>;
  /** Poll interval when streaming is off or down. Default 30s. 0 disables polling. */
  pollMs?: number;
  onError?: (e: unknown) => void;
  onChange?: (flags: Record<string, Flag>) => void;
}

/** Cached ruleset: loaded once, refreshed by the stream (or polling), evaluated in memory. */
export class FlagStore {
  #flags: Record<string, Flag> | undefined;
  #loading: Promise<Record<string, Flag>> | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #abort: AbortController | undefined;
  #closed = false;

  constructor(private readonly o: FlagStoreOptions) {}

  /** Current ruleset; the first call loads it and starts live updates. */
  async get(): Promise<Record<string, Flag>> {
    if (this.#flags) return this.#flags;
    this.#loading ??= this.#refresh()
      .then((f) => {
        this.#live();
        return f;
      })
      .finally(() => {
        this.#loading = undefined;
      });
    return this.#loading;
  }

  /** Replace the ruleset (tests, bootstrapping from a file). */
  set(flags: Flag[]): void {
    this.#flags = Object.fromEntries(flags.map((f) => [f.key, f]));
    this.o.onChange?.(this.#flags);
  }

  async #refresh(): Promise<Record<string, Flag>> {
    const doc = await this.o.load();
    this.set(doc.flags ?? []);
    return this.#flags ?? {};
  }

  #live(): void {
    if (this.#closed || this.#timer || this.#abort) return;
    if (this.o.stream) void this.#streamLoop();
    else this.#poll();
  }

  #poll(): void {
    const ms = this.o.pollMs ?? 30_000;
    if (!ms || this.#timer || this.#closed) return;
    this.#timer = setInterval(() => {
      this.#refresh().catch((e) => this.o.onError?.(e));
    }, ms);
    (this.#timer as { unref?: () => void }).unref?.();
  }

  async #streamLoop(): Promise<void> {
    const stream = this.o.stream;
    if (!stream) return;
    this.#abort = new AbortController();
    try {
      const res = await stream(this.#abort.signal);
      if (!res.ok || !res.body) throw new Error(`flags stream: status ${res.status}`);
      for await (const data of sseData(res.body)) {
        const doc = JSON.parse(data) as { flags?: Flag[] };
        if (Array.isArray(doc.flags)) this.set(doc.flags);
      }
    } catch (e) {
      if (!this.#closed) this.o.onError?.(e);
    }
    // Stream ended or failed: fall back to polling so the cache never goes stale.
    this.#abort = undefined;
    if (!this.#closed) this.#poll();
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#abort?.abort();
  }
}

/** Yields the `data:` payload of each server-sent event. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const dec = new TextDecoder();
  const reader = body.getReader();
  let buf = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (line === "") {
          if (data.length) yield data.join("\n");
          data = [];
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        }
        nl = buf.indexOf("\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}
