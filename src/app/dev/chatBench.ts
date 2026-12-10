import type React from 'react'

/**
 * The chat crypto bench on the web: in a bundle `src/build.mjs --serve`
 * makes, where esbuild defines `__DEV__` true, or one built with
 * `TS_CHAT_BENCH=1`, and in no other (`chatBenchOn`, `chatBenchPath.ts`).
 *
 * A production build defines both off, so the minifier drops both branches
 * below and its bundle holds no `/dev/chat-bench` route and no bench screen;
 * the unbundled tests define nothing and never load the screen either. In a
 * bench build it runs every frozen vector on the browser's WebAssembly core
 * and times it, as the phone twin (`chatBench.native.ts`) does on the native
 * core.
 */
export { chatBenchOn, chatBenchPath } from './chatBenchPath'

// eslint-disable-next-line @typescript-eslint/naming-convention
declare const __DEV__: boolean | undefined
declare const TS_CHAT_BENCH: string | undefined

// `chatBenchOn`'s test, written out here: esbuild folds a constant only in
// the module that computes it, and an imported one would leave the require
// below, and the whole screen, in a production bundle.
export const ChatBench: React.ComponentType | undefined =
  (typeof __DEV__ !== 'undefined' && __DEV__) ||
  (typeof TS_CHAT_BENCH !== 'undefined' && TS_CHAT_BENCH === '1')
    ? // Required here, not imported, so only a bench bundle holds it.
      (
        require('./ChatBenchScreen') as {
          ChatBenchScreen: React.ComponentType
        }
      ).ChatBenchScreen
    : undefined
