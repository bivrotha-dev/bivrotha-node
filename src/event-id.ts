// Deterministic event ids (EV-18): the same facts always give the same id, in every SDK, so a fact
// reported by two systems (or one that is re-run) is one event: the first send is accepted, the
// others come back `duplicate`. The rule is in docs/guides/dedupe.md, the vectors in
// sdk/conformance.json (section eventIdFrom). A plain SHA-1 below keeps this synchronous and free of
// platform crypto, so it runs the same in Node, Deno, Bun and edge runtimes.

function sha1(data: Uint8Array): Uint8Array {
  const n = data.length;
  const words = new Uint32Array((((n + 8) >> 6) + 1) * 16);
  for (let i = 0; i < n; i++)
    words[i >> 2] = (words[i >> 2] ?? 0) | ((data[i] ?? 0) << (24 - (i % 4) * 8));
  words[n >> 2] = (words[n >> 2] ?? 0) | (0x80 << (24 - (n % 4) * 8));
  words[words.length - 2] = Math.floor(n / 0x20000000);
  words[words.length - 1] = (n * 8) >>> 0;
  const rotl = (x: number, k: number) => (x << k) | (x >>> (32 - k));
  const h = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476, 0xc3d2e1f0 | 0];
  const w = new Int32Array(80);
  for (let off = 0; off < words.length; off += 16) {
    for (let t = 0; t < 80; t++)
      w[t] =
        t < 16
          ? (words[off + t] ?? 0) | 0
          : rotl((w[t - 3] ?? 0) ^ (w[t - 8] ?? 0) ^ (w[t - 14] ?? 0) ^ (w[t - 16] ?? 0), 1);
    let [a, b, c, d, e] = h as [number, number, number, number, number];
    for (let t = 0; t < 80; t++) {
      const [f, k] =
        t < 20
          ? [(b & c) | (~b & d), 0x5a827999]
          : t < 40
            ? [b ^ c ^ d, 0x6ed9eba1]
            : t < 60
              ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc]
              : [b ^ c ^ d, 0xca62c1d6];
      const next = (rotl(a, 5) + (f as number) + e + (k as number) + (w[t] ?? 0)) | 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = next;
    }
    h[0] = ((h[0] ?? 0) + a) | 0;
    h[1] = ((h[1] ?? 0) + b) | 0;
    h[2] = ((h[2] ?? 0) + c) | 0;
    h[3] = ((h[3] ?? 0) + d) | 0;
    h[4] = ((h[4] ?? 0) + e) | 0;
  }
  const out = new Uint8Array(20);
  h.forEach((x, i) => {
    out[i * 4] = x >>> 24;
    out[i * 4 + 1] = (x >>> 16) & 255;
    out[i * 4 + 2] = (x >>> 8) & 255;
    out[i * 4 + 3] = x & 255;
  });
  return out;
}

// RFC 4122 name-based UUID, version 5: SHA-1 of the namespace bytes followed by the name.
function uuid5(namespace: Uint8Array, name: string): Uint8Array {
  const nm = new TextEncoder().encode(name);
  const buf = new Uint8Array(16 + nm.length);
  buf.set(namespace);
  buf.set(nm, 16);
  const id = sha1(buf).slice(0, 16);
  id[6] = ((id[6] ?? 0) & 0x0f) | 0x50;
  id[8] = ((id[8] ?? 0) & 0x3f) | 0x80;
  return id;
}

const DNS_NAMESPACE = Uint8Array.from([
  0x6b, 0xa7, 0xb8, 0x10, 0x9d, 0xad, 0x11, 0xd1, 0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8,
]);

const text = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/**
 * A deterministic event id: a UUIDv5 whose namespace is UUIDv5(DNS namespace, `namespace`) and whose
 * name is `parts` joined with U+001F, as UTF-8. Use the ids of the fact itself as the parts
 * (`eventIdFrom("orders", "shop-1", "o-1")`), so every system that reports the fact derives the
 * same id. Parts must not contain U+001F.
 */
export function eventIdFrom(namespace: string, ...parts: string[]): string {
  if (typeof namespace !== "string" || namespace === "")
    throw new TypeError("eventIdFrom: namespace must be a non-empty string");
  const b = uuid5(uuid5(DNS_NAMESPACE, namespace), parts.join("\x1f"));
  const h = text(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** JSON with object keys sorted at every level, so equal values always give equal text. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * The id importEvents gives a row that carries no eventId (EV-Q2): derived from what the row says,
 * so running the same file again sends the same ids and every row comes back `duplicate`. Two rows
 * of one file that say exactly the same thing share an id and are one event; give such rows an
 * eventId to keep both.
 */
export function importEventId(e: {
  event: string;
  occurredAt: string | Date;
  subject?: unknown;
  props?: unknown;
}): string {
  const at = typeof e.occurredAt === "string" ? e.occurredAt : e.occurredAt.toISOString();
  return eventIdFrom(
    "bivrotha.import",
    e.event,
    at,
    canonicalJson(e.subject ?? {}),
    canonicalJson(e.props ?? {}),
  );
}
