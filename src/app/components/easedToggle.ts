import { useLayoutEffect, useRef } from 'react'
import {
  ReduceMotion,
  type SharedValue,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { easeOutCubic } from './stateMotion'

/** How long a choice takes to fill, and to empty, a little faster. */
const FILL_MS = 160
const EMPTY_MS = 120

/**
 * How far a choice is made, from 0 to 1, on the UI thread: a choice, a chip or
 * a switch takes every colour of its own from this one value
 * (`interpolateColor`), so they arrive together. It stands at once where it is
 * first drawn. A colour that eases is a fade, so Reduce Motion keeps it.
 */
export function useEasedToggle(on: boolean): SharedValue<number> {
  const progress = useSharedValue(on ? 1 : 0)
  const last = useRef(on)
  useLayoutEffect(() => {
    if (last.current === on) return
    last.current = on
    progress.value = withTiming(on ? 1 : 0, {
      duration: on ? FILL_MS : EMPTY_MS,
      easing: easeOutCubic,
      reduceMotion: ReduceMotion.Never
    })
  }, [on, progress])
  return progress
}

/**
 * `color` with no alpha, so a fill fading in from nothing stays its own hue
 * rather than passing through a grey. A colour it cannot read is
 * `transparent`.
 */
export function clearOf(color: string): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color)?.[1]
  if (hex != null) {
    const full =
      hex.length === 3
        ? hex.replace(/./g, digit => digit + digit)
        : hex.slice(0, 6)
    const [r, g, b] = [0, 2, 4].map(at => parseInt(full.slice(at, at + 2), 16))
    return `rgba(${r}, ${g}, ${b}, 0)`
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(color)
  if (rgb != null) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, 0)`
  return 'transparent'
}
