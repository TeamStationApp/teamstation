import { useSyncExternalStore } from 'react'
import { AccessibilityInfo } from 'react-native'

/** The last answer heard. */
let known: boolean | undefined
/** Whether `known` was heard since somebody has been listening without a gap. */
let current = false
const listeners = new Set<() => void>()
let subscription: { remove: () => void } | undefined

function hear(value: boolean): void {
  known = value
  current = true
  for (const listener of listeners) listener()
}

/**
 * One listener and one query of the device's setting for every caller, for as
 * long as there is one: a list whose every row asks costs no more than one
 * row. A live change wins over the query, whenever that answers.
 */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    let answered = false
    const held = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      value => {
        answered = true
        hear(value)
      }
    )
    subscription = held
    const accept = (value: boolean): void => {
      if (!answered && subscription === held) hear(value)
    }
    AccessibilityInfo.isReduceMotionEnabled()
      .then(accept)
      .catch(() => {
        accept(false)
      })
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    subscription?.remove()
    subscription = undefined
    current = false
  }
}

const lastAnswer = (): boolean => known ?? true
const currentAnswer = (): boolean => (current ? known! : true)

/**
 * Observe live accessibility changes without a stale initial query winning.
 *
 * Until the device has answered a view assumes reduced motion. One that is
 * `remembered` starts from the last answer instead, so a view that moves to
 * another screen tree (the tab bar) can animate on its first frame.
 */
export function useMotionPreference(remembered = false): boolean {
  const answer = remembered ? lastAnswer : currentAnswer
  return useSyncExternalStore(subscribe, answer, answer)
}
