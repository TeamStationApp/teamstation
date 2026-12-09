/**
 * The chat crypto bench's address on the web: in a bundle `src/build.mjs
 * --serve` makes, where esbuild defines `__DEV__` true, and in a build made
 * with `TS_CHAT_BENCH=1` (a stack's test build, `src/buildTestOptIns.mjs`),
 * and in no other.
 *
 * Only the address and the gate, so the routes, which the server's Tess
 * sitemap reads as well, never import the bench itself (`chatBench.ts`). The
 * phone's twin (`chatBenchPath.native.ts`) takes it from the phone's bench.
 */
// esbuild's and React Native's names for them, which nothing defines on the
// server or in the unbundled tests, so they are declared here rather than
// taken from the app's globals, and every read is guarded by `typeof`.
// eslint-disable-next-line @typescript-eslint/naming-convention
declare const __DEV__: boolean | undefined
declare const TS_CHAT_BENCH: string | undefined

/**
 * Whether this bundle holds the bench. esbuild's define replaces the names
 * inside `typeof` too, so a bundle folds this to a constant, and a production
 * one (`__DEV__` false, `TS_CHAT_BENCH` empty) drops the bench.
 */
export const chatBenchOn: boolean =
  (typeof __DEV__ !== 'undefined' && __DEV__) ||
  (typeof TS_CHAT_BENCH !== 'undefined' && TS_CHAT_BENCH === '1')

export const chatBenchPath: string | undefined = chatBenchOn
  ? '/dev/chat-bench'
  : undefined
