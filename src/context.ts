/**
 * Request context (`import { withSubject, fromContext } from "@bivrotha/node/context"`): bind a request's
 * consent, subject and end-user context once, and `fromContext()` returns that client anywhere below,
 * across awaits, without passing it through every function. Uses AsyncLocalStorage (Node, Bun, Deno,
 * and edge runtimes that provide node:async_hooks).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Bivrotha, EventMap } from "./index.js";
import { type MiddlewareOptions, requestState } from "./middleware.js";

const als = new AsyncLocalStorage<Bivrotha<never>>();

/** What `client.forRequest()` takes. */
export type RequestBinding = Parameters<Bivrotha<EventMap>["forRequest"]>[0];

/** Runs `fn` with `client.forRequest(binding)` as the current client; returns what `fn` returns. */
export function withSubject<T, E extends EventMap = EventMap>(
  client: Bivrotha<E>,
  binding: RequestBinding,
  fn: () => T,
): T {
  return als.run(client.forRequest(binding) as unknown as Bivrotha<never>, fn);
}

/** The client bound by `withSubject` or `expressContext` for this request, or undefined outside one. */
export function fromContext<E extends EventMap = EventMap>(): Bivrotha<E> | undefined {
  return als.getStore() as unknown as Bivrotha<E> | undefined;
}

/**
 * Express/Connect middleware: reads consent, anonymous id and end-user context from the request like
 * `express()` of `@bivrotha/node/middleware` and binds them for everything the handler calls.
 */
export function expressContext<E extends EventMap>(client: Bivrotha<E>, o: MiddlewareOptions = {}) {
  return (
    req: {
      headers: Record<string, string | string[] | undefined>;
      socket?: { remoteAddress?: string };
      originalUrl?: string;
      url?: string;
    },
    _res: unknown,
    next: () => void,
  ) => {
    const get = (n: string) => {
      const v = req.headers[n.toLowerCase()];
      return Array.isArray(v) ? v.join(", ") : v;
    };
    const s = requestState(get, o, req.socket?.remoteAddress, req.originalUrl ?? req.url);
    withSubject(client, s, next);
  };
}
