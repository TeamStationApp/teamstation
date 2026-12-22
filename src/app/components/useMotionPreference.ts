import { useEffect, useState } from 'react'
import { AccessibilityInfo } from 'react-native'

/** The last answer any view heard. */
let known: boolean | undefined
/** Whether `known` was heard since the views now on screen began to listen. */
let heard = false
/** Every view on screen that follows the setting. */
const views = new Set<(reduced: boolean) => void>()
let stop: (() => void) | undefined

function tell(value: boolean): void {
  known = value
  heard = true
  for (const view of [...views]) view(value)
}

/** One subscription and one query, however many views follow the setting. */
function listen(): () => void {
  let active = true
  let changed = false
  heard = false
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

/**
 * Observe live accessibility changes without a stale initial query winning.
 *
 * Until the setting is known a view assumes reduced motion. One that is
 * `remembered` starts from the last answer instead, so a view that moves to
 * another screen tree (the tab bar) can animate on its first frame. The views
 * on screen share one subscription, since a list draws many of them.
 */
export function useMotionPreference(remembered = false): boolean {
  const [reduced, setReduced] = useState(remembered ? (known ?? true) : true)
  useEffect(() => {
    views.add(setReduced)
    if (stop == null) stop = listen()
    else if (heard) setReduced(known ?? true)
    return () => {
      views.delete(setReduced)
      if (views.size > 0) return
      stop?.()
      stop = undefined
    }
  }, [])
  return reduced
}
