import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

/**
 * Whether what covers a screen while it loads still stands: while `covers`,
 * and on the phones until the screen beneath has been on the display for a
 * frame. A phone draws a heavy screen for the first time in one long frame,
 * which would use up a fade begun in the same render. A browser draws it in
 * the render that lets the cover go.
 */
export function useUntilDrawn(covers: boolean): boolean {
  const [held, setHeld] = useState(covers)
  if (covers && !held) setHeld(true)
  useEffect(() => {
    if (covers || !held || Platform.OS === 'web') return
    let live = true
    const drawn = (): void => {
      if (live) setHeld(false)
    }
    // Counted on the thread that draws: the first frame after the screen's
    // views are made draws them, and the second finds them on the display.
    scheduleOnUI(() => {
      'worklet'
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          scheduleOnRN(drawn)
        })
      })
    })
    return () => {
      live = false
    }
  }, [covers, held])
  return covers || (held && Platform.OS !== 'web')
}
