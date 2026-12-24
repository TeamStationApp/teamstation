import { useEffect, useState, useSyncExternalStore } from 'react'
import { AccessibilityInfo } from 'react-native'

/** The last answer heard: none before the first. */
let known: boolean | undefined
/** Whether it was heard since the phone was last asked. */
let answered = false
/** Whoever shows something by it; the phone is asked once for all of them. */
const readers = new Set<() => void>()
let stop: (() => void) | undefined

function tell(value: boolean): void {
  if (answered && known === value) return
  answered = true
  known = value
  for (const reader of [...readers]) reader()
}

/** Observes live changes, without a stale first answer winning over one. */
function listen(): () => void {
  let active = true
  let changed = false
  const subscription = AccessibilityInfo.addEventListener(
    'reduceMotionChanged',
    value => {
      changed = true
      tell(value)
    }
  )
  const accept = (value: boolean): void => {
    if (active && !changed) tell(value)
  }
  AccessibilityInfo.isReduceMotionEnabled()
    .then(accept)
    .catch(() => {
      accept(false)
    })
  return () => {
    active = false
    subscription.remove()
  }
}

function subscribe(reader: () => void): () => void {
  readers.add(reader)
  stop ??= listen()
  return () => {
    readers.delete(reader)
    if (readers.size > 0) return
    stop?.()
    stop = undefined
    answered = false
  }
}

const lastAnswer = (): boolean => known ?? true
const answerNow = (): boolean => (answered ? lastAnswer() : true)

/**
 * Whether the viewer wants less motion, live. One listener and one query serve
 * the whole app: a history row alone reads this a dozen times.
 *
 * Until the first answer a view assumes reduced motion, and as it is first
 * drawn. One that is `remembered` starts from the last answer instead, so a
 * view that moves to another screen tree (the tab bar) can animate on its
 * first frame.
 */
export function useMotionPreference(remembered = false): boolean {
  const answer = remembered ? lastAnswer : answerNow
  const reduced = useSyncExternalStore(subscribe, answer, answer)
  const [drawn, setDrawn] = useState(remembered)
  useEffect(() => {
    setDrawn(true)
  }, [])
  return drawn ? reduced : true
}
