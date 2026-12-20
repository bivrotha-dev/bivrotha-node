// Types for `expect.extend(matchers)` in vitest: `/// <reference types="@bivrotha/node/testing/vitest" />`
// or `import type {} from "@bivrotha/node/testing/vitest"`. A file of its own so projects that do not
// use vitest never load `declare module "vitest"` (compare testing-jest.d.ts and fastify.ts).
import type { BivrothaMatchers } from "./testing.js";

declare module "vitest" {
  // biome-ignore lint/suspicious/noExplicitAny: vitest declares Assertion<T = any>
  interface Assertion<T = any> extends BivrothaMatchers<T> {}
  interface AsymmetricMatchersContaining extends BivrothaMatchers {}
}
