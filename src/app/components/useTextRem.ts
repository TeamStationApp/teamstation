import { useCallback, useSyncExternalStore } from 'react'
import { Dimensions } from 'react-native'

import { useTheme } from '../theme/ThemeContext'

function subscribe(listener: () => void): () => void {
  const subscription = Dimensions.addEventListener('change', listener)
  return () => {
    subscription.remove()
  }
}

/** A phone's text size, 1 at the normal one and under it, and in a browser. */
const textScale = (): number => Math.max(1, Dimensions.get('window').fontScale)

/**
 * `theme.rem` for a length that holds text and cannot grow with it, such as
 * the height of a table's rows, whose names stand still while its cells
 * scroll beside them: each half is given the same height, and the height
 * follows the phone's text size, in whole pixels, so neither half is drawn a
 * pixel off the other.
 */
export function useTextRem(): (size: number) => number {
  const { rem } = useTheme()
  const scale = useSyncExternalStore(subscribe, textScale)
  return useCallback(
    (size: number) => (scale === 1 ? rem(size) : Math.round(rem(size) * scale)),
    [rem, scale]
  )
}
