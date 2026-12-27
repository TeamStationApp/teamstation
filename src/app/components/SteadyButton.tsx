import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  PixelRatio,
  Platform,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'

import { Button, type ButtonProps } from './Button'
import { StateCrossFade } from './StateCrossFade'

export interface SteadyButtonProps extends ButtonProps {
  /**
   * Every label it can show, for a button that hugs its label: it is never
   * narrower than the widest of them. Left out for one its column stretches,
   * whose width no label decides.
   */
  labels?: readonly string[]
  /** Where it stands in its container: its `alignSelf`, its share of a row. */
  place?: StyleProp<ViewStyle>
}

/**
 * The shared `Button` at one width (`ui-state-animation`): when its label or
 * its fill changes, or a spinner takes the label's place, its look fades out
 * and the new one in where it stands, and nothing beside it moves. It stays
 * the same mounted button throughout, so the keyboard's focus stays on it, and
 * while it is busy it keeps a spoken label.
 *
 * The state is settled at the press: until the new look is drawn, a second
 * press does nothing.
 */
export function SteadyButton({
  labels,
  place,
  ...button
}: SteadyButtonProps): React.ReactElement {
  const { label, kind, color, busy = false, accessibilityLabel, style } = button
  const widest = useWidestLabel(labels, button)
  const latest = useRef(button)
  latest.current = button
  const press = useCallback((): void => {
    const { busy, disabled, onPress } = latest.current
    if (busy !== true && disabled !== true) onPress()
  }, [])
  return (
    <View style={place} onLayout={widest.handleLayout}>
      {widest.copy}
      <StateCrossFade
        id={[label, kind, color, busy ? 'busy' : ''].join('\n')}
        sequential
      >
        <Button
          {...button}
          accessibilityLabel={
            busy ? (accessibilityLabel ?? label) : accessibilityLabel
          }
          onPress={press}
          style={[style, widest.width != null && { minWidth: widest.width }]}
        />
      </StateCrossFade>
    </View>
  )
}

/**
 * How wide a `Button` is with the widest of `labels`, read from a copy that is
 * drawn unseen and gone before the first frame is painted. None before that,
 * or without `labels`.
 */
export function useWidestLabel(
  labels: readonly string[] | undefined,
  look: Omit<ButtonProps, 'label' | 'onPress'>
): {
  width: number | undefined
  /** Draw it in a view that takes `handleLayout` too. */
  copy: React.ReactNode
  handleLayout: () => void
} {
  // The labels at the size the phone's text setting gives them.
  const key =
    labels == null
      ? undefined
      : [PixelRatio.getFontScale(), ...labels].join('\n')
  const [read, setRead] = useState<{ key?: string; width?: number }>({})
  const measuring = labels != null && read.key !== key
  const inner = useRef<React.ComponentRef<typeof View>>(null)
  useLayoutEffect(() => {
    if (measuring) setRead({ key, width: widthNow(inner.current) })
  }, [measuring, key])
  return {
    width: measuring ? undefined : read.width,
    copy: measuring ? (
      <View
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={unseen}
      >
        <View ref={inner}>
          {labels.map(label => (
            <Button
              key={label}
              label={label}
              kind={look.kind}
              compact={look.compact}
              small={look.small}
              icon={look.icon}
              style={look.style}
              labelStyle={look.labelStyle}
              disabled
              onPress={nothing}
            />
          ))}
        </View>
      </View>
    ) : null,
    handleLayout: () => {
      // First drawn on a page behind another, it had no width to read.
      if (!measuring && key != null && read.width == null && web) setRead({})
    }
  }
}

const web = Platform.OS === 'web'

const nothing = (): void => {}

/** Room for any label on one line, out of the page's flow. */
const unseen = {
  position: 'absolute',
  left: 0,
  top: 0,
  width: 1000,
  height: 0,
  overflow: 'hidden',
  opacity: 0,
  alignItems: 'flex-start',
  pointerEvents: 'none'
} as const

/** A view's own width as just laid out, whatever scales the view it is in. */
function widthNow(
  view: React.ComponentRef<typeof View> | null
): number | undefined {
  const node = view as unknown as HTMLElement | null
  if (node == null) return undefined
  const width = web
    ? Number.parseFloat(getComputedStyle(node).width)
    : node.getBoundingClientRect().width
  return width > 0 ? width : undefined
}
