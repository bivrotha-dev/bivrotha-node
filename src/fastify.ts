/**
 * Typed Fastify plugin (DX-39): `import bivrothaFastify from "@bivrotha/node/fastify"`, then
 * `app.register(bivrothaFastify(client))` and `request.bivrotha` is a typed per-request client.
 * The `declare module "fastify"` below lives in this file on purpose: putting it in middleware.ts
 * would raise TS2664 for Express and Next.js projects that do not have fastify installed.
 */
import type { FastifyPluginAsync } from "fastify";
import type { Bivrotha, EventMap, RequestClient } from "./index.js";
import { type MiddlewareOptions, fastify as untyped } from "./middleware.js";

declare module "fastify" {
  interface FastifyRequest {
    /** The client bound to this request: its consent cookie, IP, user agent and page. */
    bivrotha: RequestClient;
  }
}

export type { MiddlewareOptions, RequestClient };

/**
 * Registers `request.bivrotha` (consent from the `bvr_consent` cookie, end-user IP and UA) and
 * flushes the client when the app closes. Fastify 4 and 5.
 * @since unreleased
 */
export function bivrothaFastify<E extends EventMap>(
  client: Bivrotha<E>,
  o: MiddlewareOptions = {},
): FastifyPluginAsync {
  return untyped(client, o) as unknown as FastifyPluginAsync;
}

export default bivrothaFastify;
