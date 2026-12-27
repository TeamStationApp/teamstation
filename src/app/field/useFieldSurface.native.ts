import { type RefObject, useRef } from 'react'
import type { HostInstance, ViewStyle } from 'react-native'

import type { Insets } from '../platform/insets'
import { useInsets } from '../platform/safeArea.native'
import { fieldSafePadding } from './fieldSafeArea'

// Translucent fallback until the native renderer chooses its blur host.
export const glassStyle: ViewStyle = {}

/** An app's window never scrolls, so there is no strip above the scorer. */
export function scoringBand(_colour: string): ViewStyle {
  return {}
}

export function useFieldSurface(
  _mode?: 'field' | 'scoring' | 'contained',
  _active?: boolean
): {
  ref: RefObject<HostInstance | null>
  root: ViewStyle
  place: ViewStyle
  fill: ViewStyle
  safe: ViewStyle
} {
  const ref = useRef<HostInstance>(null)
  const insets = useInsets()
  return {
    ref,
    root: { flex: 1, overflow: 'hidden' },
    place: { flex: 1, overflow: 'hidden' },
    fill: { position: 'absolute', inset: 0, overflow: 'hidden' },
    safe: fieldSafePadding(insets)
  }
}

/** An app has no pull-to-refresh of the page to hold back. */
export function usePullContained(_active: boolean): void {}

/** The hardware insets in points: the safe area's own numbers. */
export function useFieldInsets(): Insets {
  return useInsets()
}
