/**
 * Framework helpers (NODE-10): `import { express, fastify, nextRequest } from "@bivrotha/node/middleware"`.
 * Each reads the consent cookie, builds a per-request client and forwards the end user's IP and UA.
 * No framework is imported: the helpers use the request shapes structurally.
 */
import type { Bivrotha, Context, EventMap, Subject } from "./index.js";
import { type Purpose, purposeName } from "./purposes.js";
import { validTraceparent } from "./trace.js";

export interface MiddlewareOptions {
  /**
   * Cookie with the visitor's granted purposes: `analytics,personalization` or a JSON array.
   * Default `bvr_consent`, which the browser SDK writes with `init({ consentCookie: true })`. When
   * unset, the old name `bv_consent` is still read if `bvr_consent` is absent.
   */
  consentCookie?: string;
  /**
   * Cookie with the anonymous id. Default `bvr_aid`, which the browser SDK writes with
   * `init({ storage: "cookie" })`. When unset, the old name `bv_aid` is still read if `bvr_aid` is absent.
   */
  anonymousIdCookie?: string;
  /** Use the first X-Forwarded-For address (behind your own proxy or load balancer). Default true. */
  trustProxy?: boolean;
  /** Override how consent is read, e.g. from your session store. */
  consent?: (h: HeaderGetter) => readonly Purpose[] | undefined;
  /** Your account id for the request, e.g. from your session. */
  accountId?: (h: HeaderGetter) => string | undefined;
}

export type HeaderGetter = (name: string) => string | undefined;

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || k in out) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

/** Known purposes in a cookie value; unknown names are ignored (fail closed). */
export function parseConsent(v: string | undefined): Purpose[] {
  if (!v) return [];
  let list: unknown = v;
  if (v.trim().startsWith("[")) {
    try {
      list = JSON.parse(v);
    } catch {
      return [];
    }
  }
  const items = Array.isArray(list) ? list : String(list).split(/[,\s|]+/);
  return items
    .map((p) => (typeof p === "string" ? purposeName(p) : undefined))
    .filter((p): p is NonNullable<typeof p> => !!p);
}

/** The consent, subject and context of one request. */
export function requestState(
  h: HeaderGetter,
  o: MiddlewareOptions = {},
  socketIp?: string,
  url?: string,
): { consent: readonly Purpose[]; subject: Subject; context: Context; traceparent?: string } {
  const cookies = parseCookies(h("cookie"));
  // The defaults are the browser SDK's names; the pre-0.5 names are a fallback only when the option is unset.
  const pick = (name: string | undefined, current: string, legacy: string) =>
    name !== undefined ? cookies[name] : (cookies[current] ?? cookies[legacy]);
  const consent =
    o.consent?.(h) ?? parseConsent(pick(o.consentCookie, "bvr_consent", "bv_consent"));
  const fwd = o.trustProxy === false ? undefined : h("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = fwd || h("x-real-ip") || socketIp;
  const anonymousId = pick(o.anonymousIdCookie, "bvr_aid", "bv_aid");
  const accountId = o.accountId?.(h);
  const ua = h("user-agent");
  const locale = h("accept-language")?.split(",")[0]?.split(";")[0]?.trim();
  const referrer = h("referer");
  // DX-107: the incoming request's W3C trace context rides on every event tracked for it
  const traceparent = validTraceparent(h("traceparent")?.trim());
  return {
    consent,
    subject: { ...(anonymousId ? { anonymousId } : {}), ...(accountId ? { accountId } : {}) },
    context: {
      ...(ip ? { ip } : {}),
      ...(ua ? { userAgent: ua } : {}),
      ...(locale ? { locale } : {}),
      ...(url || referrer
        ? { page: { ...(url ? { url } : {}), ...(referrer ? { referrer } : {}) } }
        : {}),
    },
    ...(traceparent ? { traceparent } : {}),
  };
}

const nodeHeaders =
  (headers: Record<string, string | string[] | undefined>): HeaderGetter =>
  (n) => {
    const v = headers[n.toLowerCase()];
    return Array.isArray(v) ? v.join(", ") : v;
  };

type NodeReq = {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  originalUrl?: string;
  url?: string;
  bivrotha?: unknown;
};

/** Express/Connect: `app.use(express(client))`; then `req.bivrotha.track(...)`. */
export function express<E extends EventMap>(client: Bivrotha<E>, o: MiddlewareOptions = {}) {
  return (req: NodeReq, _res: unknown, next: () => void) => {
    const s = requestState(
      nodeHeaders(req.headers),
      o,
      req.socket?.remoteAddress,
      req.originalUrl ?? req.url,
    );
    req.bivrotha = client.forRequest(s);
    next();
  };
}

/**
 * Fastify: `app.register(fastify(client))`; then `request.bivrotha`. Also flushes on close.
 * Untyped: `request.bivrotha` is not known to TypeScript. Import `bivrothaFastify` from
 * `@bivrotha/node/fastify` for the typed plugin (same behaviour).
 * Wrapped with Symbol.for("skip-override") so the decoration is visible app-wide, as fastify-plugin does.
 */
export function fastify<E extends EventMap>(client: Bivrotha<E>, o: MiddlewareOptions = {}) {
  type App = {
    decorateRequest(name: string, v: unknown): void;
    addHook(
      name: "onRequest",
      fn: (req: NodeReq & { raw?: NodeReq; ip?: string }) => Promise<void>,
    ): void;
    addHook(name: "onClose", fn: () => Promise<void>): void;
  };
  const plugin = async (app: App) => {
    app.decorateRequest("bivrotha", null);
    app.addHook("onRequest", async (req) => {
      req.bivrotha = client.forRequest(requestState(nodeHeaders(req.headers), o, req.ip, req.url));
    });
    app.addHook("onClose", () => client.shutdown());
  };
  (plugin as unknown as Record<symbol, boolean>)[Symbol.for("skip-override")] = true;
  return plugin;
}

/**
 * Next.js route handlers, middleware and any Fetch-API runtime (Workers, Bun, Deno):
 * `const bv = nextRequest(client, request)`. Pair with `after(() => client.flush())` or `waitUntil`.
 */
export function nextRequest<E extends EventMap>(
  client: Bivrotha<E>,
  req: Request,
  o: MiddlewareOptions = {},
) {
  const h: HeaderGetter = (n) => req.headers.get(n) ?? undefined;
  return client.forRequest(requestState(h, o, undefined, req.url));
}
