import { createContext, useContext, useEffect, useState } from 'react'
import { AccessibilityInfo } from 'react-native'

/** The last answer any caller heard. */
let known: boolean | undefined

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
 * Until its own query returns a view assumes reduced motion. One that is
 * `remembered` starts from the last answer instead, so a view that moves to
 * another screen tree (the tab bar) can animate on its first frame. One under
 * a `SharedMotionPreference` has that one's answer.
 */
export function useMotionPreference(remembered = false): boolean {
  const shared = useContext(SharedMotionPreference)
  const follows = shared == null
  const [reduced, setReduced] = useState(remembered ? (known ?? true) : true)
  useEffect(() => {
    if (!follows) return
    let active = true
    let changed = false
    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      value => {
        changed = true
        known = value
        setReduced(value)
      }
    )
    const accept = (value: boolean): void => {
      if (active && !changed) {
        known = value
        setReduced(value)
      }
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
  }, [follows])
  return shared ?? reduced
}
