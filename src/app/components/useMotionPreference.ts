/* eslint-disable @typescript-eslint/unbound-method -- The module's functions are kept only to compare by identity, never called unbound. */
import { createContext, useContext, useSyncExternalStore } from 'react'
import { AccessibilityInfo } from 'react-native'

/**
 * Whether the app follows the system's Reduce Motion setting. Off: motion
 * plays in full for everyone, and nothing here asks the system. To support
 * the setting, turn this on, then check each caller of this module with it on.
 * The Apple TV app's native views have a constant of their own, in
 * TVPresentation.m.
 */
const FOLLOWS_SYSTEM = false

/** The unit tests' setup sets the global: they stub the system's answer. */
let follows =
  (globalThis as { TS_FOLLOW_REDUCE_MOTION?: boolean })
    .TS_FOLLOW_REDUCE_MOTION ?? FOLLOWS_SYSTEM

/**
 * With the setting not followed: whether the first views that ask have been
 * committed (`launchDrawn`).
 */
let drawn = false

/**
 * The system's Reduce Motion setting, kept once for the whole app: one
 * `reduceMotionChanged` subscription and one query, shared by every view
 * that asks, however many rows of a list mount. It subscribes when the first
 * view mounts and lets go when the last unmounts.
 */
interface Watch {
  /** The functions it subscribed and asked through. */
  subscribe: typeof AccessibilityInfo.addEventListener
  query: typeof AccessibilityInfo.isReduceMotionEnabled
  subscription: { remove: () => void }
  /** The setting has been heard since this watch began: a query or a change. */
  settled: boolean
  /** A change was heard, so an answer to the earlier query is stale. */
  changed: boolean
}

/** The last answer heard, kept after the last view unmounts. */
let known: boolean | undefined
let watch: Watch | undefined
const views = new Set<() => void>()

function hear(value: boolean): void {
  known = value
  for (const view of views) view()
}

function startWatch(): void {
  const started: Watch = {
    subscribe: AccessibilityInfo.addEventListener,
    query: AccessibilityInfo.isReduceMotionEnabled,
    settled: false,
    changed: false,
    subscription: AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      value => {
        if (watch !== started) {
          // Heard as the last view went: the next one starts from it.
          if (watch == null) known = value
          return
        }
        started.changed = true
        started.settled = true
        hear(value)
      }
    )
  }
  watch = started
  const accept = (value: boolean): void => {
    // A newer watch, or a change heard since asking, has the last word.
    if (watch !== started || started.changed) return
    started.settled = true
    hear(value)
  }
  AccessibilityInfo.isReduceMotionEnabled()
    .then(accept)
    .catch(() => {
      accept(false)
    })
}

function stopWatch(): void {
  const stopping = watch
  watch = undefined
  stopping?.subscription.remove()
}

/** For a view with nothing to follow. */
const watchNothing = (): (() => void) => () => undefined

function subscribe(view: () => void): () => void {
  if (!follows) {
    drawn = true
    return watchNothing()
  }
  // A test that replaces the module's functions while views are mounted gets
  // a watch through the new ones.
  const replaced =
    watch != null &&
    (watch.subscribe !== AccessibilityInfo.addEventListener ||
      watch.query !== AccessibilityInfo.isReduceMotionEnabled)
  // Only a replaced watch needs the views already watching, so an ordinary
  // mount stays O(1) however many views are mounted.
  const others = replaced ? [...views] : []
  if (replaced) stopWatch()
  views.add(view)
  if (watch == null) startWatch()
  // Those already watching now wait for the new watch's answer.
  for (const other of others) other()
  return () => {
    views.delete(view)
    if (views.size === 0) stopWatch()
  }
}

/** Until this watch has heard the setting, a view assumes reduced motion. */
const current = (): boolean =>
  follows && (watch?.settled === true ? (known ?? true) : true)

/**
 * The last answer heard, or reduced motion before there is one: for a view
 * that reads it as it starts to move, with no listener of its own.
 */
export function reducedMotionNow(): boolean {
  return follows && (known ?? true)
}

/** What is read of the page, typed here: the phone's build has no DOM library. */
interface MotionPage {
  matchMedia?: (query: string) => { matches: boolean }
}

/**
 * The page's own answer, or reduced motion where the browser does not say:
 * for a view of the web's that reads it at once, as it comes, with no
 * listener. `useMotionPreference` answers only after the first frame.
 */
export function pageReducedMotion(): boolean {
  if (!follows) return false
  const page = (globalThis as { window?: MotionPage }).window
  return (
    typeof page?.matchMedia !== 'function' ||
    page.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** Whether the system's setting decides, for `LibraryMotion`. */
export function followsSystemMotion(): boolean {
  return follows
}

/**
 * Whether the launch has been drawn: the first views that ask have been
 * committed. What that first commit holds stands as it is, and only what
 * comes later may play an entrance. While the app follows the system it is
 * always so, as a view then waits for the system's answer instead.
 */
export function launchDrawn(): boolean {
  return follows || drawn
}

/**
 * The setting as a list follows it, for the views in its rows: they take it
 * from here, and set up no query or listener for each row.
 */
export const SharedMotionPreference = createContext<boolean | undefined>(
  undefined
)

/**
 * Whether motion is reduced: never, unless the app follows the system
 * (`FOLLOWS_SYSTEM`). Then it observes live accessibility changes without a
 * stale initial query winning, as follows.
 *
 * Until the app's watch has heard the setting a view assumes reduced motion.
 * One that is `remembered` starts from the last answer instead, so a view
 * that moves to another screen tree (the tab bar) can animate on its first
 * frame. A view that mounts while others are watching reads the answer they
 * share at once: no query of its own and no second render. One under a
 * `SharedMotionPreference` has that one's answer, and watches nothing.
 */
export function useMotionPreference(rememberedAnswer = false): boolean {
  const shared = useContext(SharedMotionPreference)
  const own = useSyncExternalStore(
    shared == null ? subscribe : watchNothing,
    rememberedAnswer ? reducedMotionNow : current,
    rememberedAnswer ? reducedMotionNow : current
  )
  return shared ?? own
}

/** Sets whether the system's setting decides: for tests only. */
export function followSystemMotion(value: boolean): void {
  follows = value
}

/** Forgets the watch, the last answer and the launch: for tests only. */
export function resetMotionPreference(): void {
  stopWatch()
  views.clear()
  known = undefined
  drawn = false
}
