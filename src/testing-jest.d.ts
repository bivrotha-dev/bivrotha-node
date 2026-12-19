// Types for `expect.extend(matchers)` in jest: `/// <reference types="@bivrotha/node/testing/jest" />`.
// Global, like @types/jest itself; kept out of testing.d.ts so other projects never see it.
declare namespace jest {
  type BivrothaMatchers<R> = import("./testing.js").BivrothaMatchers<R>;
  // biome-ignore lint/complexity/noBannedTypes: must match @types/jest's own parameter list
  interface Matchers<R, T = {}> extends BivrothaMatchers<R> {}
}
