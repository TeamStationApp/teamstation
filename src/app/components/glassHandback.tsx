import React, { useEffect, useRef, useState } from 'react'
import { StyleSheet, type ViewStyle } from 'react-native'
import Animated from 'react-native-reanimated'

/**
 * How long the pane's glass and line, the band's backdrop, and the header's
 * glass and line take to fade across when a band's scene stops or starts
 * being the stack's top (`isHandback`).
 */
export const HANDBACK_MS = 200

/**
 * A layer shown or hidden by its opacity, which eases over `HANDBACK_MS`
 * for a handback and changes at once otherwise. A CSS transition: in a
 * browser the page's own; on a phone Reanimated's, on the UI thread, for an
 * `Animated.View`.
 */
export function handbackStyle(shown: boolean, fade: boolean): ViewStyle {
  return {
    opacity: shown ? 1 : 0,
    transitionProperty: 'opacity',
    transitionDuration: fade ? `${HANDBACK_MS}ms` : '0ms',
    transitionTimingFunction: 'ease-out'
  } as unknown as ViewStyle
}

/**
 * True from the first render `on` is, and from then on. A layer of glass is
 * kept once drawn and hidden by its opacity, so a fade back in starts from
 * glass iOS has already drawn: glass made under a transparent parent never
 * draws.
 */
export function useKept(on: boolean): boolean {
  const kept = useRef(false)
  if (on) kept.current = true
  return kept.current
}

/**
 * A layer of material handed back and forth with a band's pane: kept once
 * drawn, shown or hidden by its opacity (`handbackStyle`).
 */
export function HandbackLayer(props: {
  shown: boolean
  fade: boolean
  children: React.ReactNode
}): React.ReactElement | null {
  const { shown, fade, children } = props
  const kept = useKept(shown)
  if (!kept) return null
  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, handbackStyle(shown, fade)]}
    >
      {children}
    </Animated.View>
  )
}

/**
 * `bare`, except that going bare in a handback waits `HANDBACK_MS`: for an
 * opaque fill, held while the band's pane fades in under it, where opaque
 * over opaque the hand is unseen. Going back is at once. Only that hold is
 * state, so any other change of `bare` renders once.
 */
export function useHeldBare(bare: boolean, fade: boolean): boolean {
  /** Whether this stretch of `bare` has landed: at once, or after the hold. */
  const landed = useRef(bare)
  if (!bare) landed.current = false
  else if (!fade) landed.current = true
  const [, setHeldOut] = useState(0)
  useEffect(() => {
    if (!bare || !fade || landed.current) return undefined
    const timer = setTimeout(() => {
      landed.current = true
      setHeldOut(count => count + 1)
    }, HANDBACK_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [bare, fade])
  return bare && landed.current
}
