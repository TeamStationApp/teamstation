/**
 * The web build's test opt-ins, as esbuild define text: each value is
 * `JSON.stringify` of a string, since esbuild reads a define's value as
 * JavaScript source.
 *
 * - `TS_DECLARED_AGE_LOWER` and `_UPPER`: a stand-in for Apple's age-range
 *   answer (`src/app/chat/DeclaredAgeGate.tsx`). The env's integer text on a
 *   development serve, or in a build made with `TS_DECLARED_AGE_STANDIN=1`
 *   (a stack's test build); otherwise the empty string, which the app reads
 *   as "this platform did not ask".
 * - `TS_CHAT_BENCH`: `'1'` in a build made with `TS_CHAT_BENCH=1`, which then
 *   holds the chat crypto bench (`src/app/dev/chatBenchPath.ts`); otherwise
 *   the empty string.
 *
 * No deploy script and no Mason web build sets any of them, so a production
 * bundle defines every one as the empty string.
 */
const INTEGER = /^-?\d+$/

/** The opt-ins' define text for `env`, in a serve (`serve`) or a build. */
export function testDefines(env, serve) {
  const standIn = serve || env.TS_DECLARED_AGE_STANDIN === '1'
  const age = name =>
    JSON.stringify(standIn && INTEGER.test(env[name] ?? '') ? env[name] : '')
  return {
    TS_DECLARED_AGE_LOWER: age('TS_DECLARED_AGE_LOWER'),
    TS_DECLARED_AGE_UPPER: age('TS_DECLARED_AGE_UPPER'),
    TS_CHAT_BENCH: JSON.stringify(env.TS_CHAT_BENCH === '1' ? '1' : '')
  }
}
