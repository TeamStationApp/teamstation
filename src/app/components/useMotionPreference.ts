/* eslint-disable @typescript-eslint/unbound-method -- The module's functions are kept only to compare by identity, never called unbound. */
import { createContext, useContext, useSyncExternalStore } from 'react'
import { AccessibilityInfo } from 'react-native'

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

function subscribe(view: () => void): () => void {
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
  watch?.settled === true ? (known ?? true) : true

/**
 * The last answer heard, or reduced motion before there is one: for a view
 * that reads it as it starts to move, with no listener of its own.
 */
export function reducedMotionNow(): boolean {
  return known ?? true
}

/** For a view that is handed the answer: it follows nothing of its own. */
const watchNothing = (): (() => void) => () => undefined

/**
 * The setting as a list follows it, for the views in its rows: they take it
 * from here, and set up no query or listener for each row.
 */
export const SharedMotionPreference = createContext<boolean | undefined>(
  undefined
)

/**
 * Observe live accessibility changes without a stale initial query winning.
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

/** Forgets the watch and the last answer: for tests only. */
export function resetMotionPreference(): void {
  stopWatch()
  views.clear()
  known = undefined
}
