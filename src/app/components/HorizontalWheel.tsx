import React, { useRef, useState } from 'react'
import {
  type GestureResponderEvent,
  type NativeSyntheticEvent,
  Platform,
  Text,
  View
} from 'react-native'

import { lightHaptic } from '../scoring/lightHaptic'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  directEntryOnRelease,
  dragIndex,
  gestureAxis,
  type WheelTouch
} from './wheelTouch'

export interface HorizontalWheelProps {
  orientation: 'horizontal'
  label: string
  index: number
  maximumIndex: number
  format: (index: number) => string
  onChange: (index: number) => void
  onActivate: () => void
}

/** A finite horizontal scale rendered in five slots, even for large ranges. */
export function HorizontalWheel({
  label,
  index,
  maximumIndex: limit,
  format,
  onChange,
  onActivate: open
}: HorizontalWheelProps): React.ReactElement {
  const styles = getStyles(useTheme())
  const view = useRef<React.ComponentRef<typeof View>>(null)
  const touch = useRef<WheelTouch | null>(null)
  const [width, setWidth] = useState(150)
  const [preview, setPreview] = useState<number | null>(null)
  const shown = preview ?? index
  const cell = Math.max(12, width / 5)
  const change = (next: number): void => {
    const selected = Math.min(limit, Math.max(0, next))
    if (selected !== index) onChange(selected)
  }
  const move = (event: GestureResponderEvent): void => {
    const start = touch.current
    if (start == null) return
    const { pageX, pageY } = event.nativeEvent
    start.axis = gestureAxis(start, pageX, pageY)
    if (start.axis !== 'horizontal') return
    const next = dragIndex(start, pageX, cell, limit)
    if (next !== shown) lightHaptic(view.current)
    setPreview(next)
  }
  const release = (event: GestureResponderEvent): void => {
    const start = touch.current
    touch.current = null
    setPreview(null)
    if (start == null) return
    const { pageX, pageY } = event.nativeEvent
    if (directEntryOnRelease(start, pageX, pageY, Date.now())) open()
    else if (gestureAxis(start, pageX, pageY) === 'horizontal')
      change(dragIndex(start, pageX, cell, limit))
  }
  return (
    <View
      ref={view}
      accessible
      focusable
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{
        min: 0,
        max: limit,
        now: shown,
        text: format(shown)
      }}
      accessibilityActions={[
        { name: 'increment' },
        { name: 'decrement' },
        { name: 'activate', label: 'Enter value' }
      ]}
      onAccessibilityAction={event => {
        const action = event.nativeEvent.actionName
        if (action === 'activate') open()
        else if (action === 'increment' || action === 'decrement')
          change(index + (action === 'increment' ? 1 : -1))
      }}
      onLayout={event => {
        setWidth(event.nativeEvent.layout.width)
      }}
      onStartShouldSetResponder={() => true}
      onResponderGrant={event => {
        const { pageX, pageY, locationX } = event.nativeEvent
        touch.current = {
          x: pageX,
          y: pageY,
          time: Date.now(),
          index,
          centered: Math.abs(locationX - width / 2) <= cell / 2,
          axis: null
        }
      }}
      onResponderMove={move}
      onResponderRelease={release}
      onResponderTerminationRequest={() => touch.current?.axis !== 'horizontal'}
      onResponderTerminate={() => {
        touch.current = null
        setPreview(null)
      }}
      {...(Platform.OS === 'web'
        ? {
            tabIndex: 0 as const,
            onKeyDown: (event: NativeSyntheticEvent<unknown>) => {
              const key = (event as unknown as { key: string }).key
              if (key === 'Enter' || key === ' ') {
                event.preventDefault()
                open()
                return
              }
              const next = {
                ArrowLeft: index - 1,
                ArrowRight: index + 1,
                Home: 0,
                End: limit
              }[key]
              if (next != null) {
                event.preventDefault()
                change(next)
              }
            }
          }
        : {})}
      style={styles.wheel}
    >
      <View pointerEvents="none" style={styles.choices}>
        {[-2, -1, 0, 1, 2].map(offset => {
          const n = shown + offset
          return (
            <View
              key={offset}
              style={[styles.slot, offset === 0 && styles.selected]}
            >
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={[
                  styles.value,
                  offset === 0
                    ? styles.current
                    : Math.abs(offset) === 1
                      ? styles.near
                      : styles.far
                ]}
              >
                {n >= 0 && n <= limit ? format(n) : ''}
              </Text>
            </View>
          )
        })}
      </View>
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  wheel: {
    flex: 1,
    minWidth: 96,
    height: 48,
    justifyContent: 'center',
    overflow: 'hidden',
    ...Platform.select({
      web: { touchAction: 'pan-y' as const, userSelect: 'none' as const }
    })
  },
  choices: { flexDirection: 'row', alignItems: 'center' },
  slot: { flex: 1, height: 36, justifyContent: 'center', alignItems: 'center' },
  selected: {
    backgroundColor: theme.containerBackgroundColor,
    borderBottomWidth: 1,
    borderTopWidth: 1,
    borderColor: theme.defaultBorderColor
  },
  value: {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont,
    fontVariant: ['tabular-nums']
  },
  current: {
    fontFamily: theme.semiBoldTextFont,
    color: theme.activeColor,
    fontSize: theme.rem(1)
  },
  near: { opacity: 0.68, fontSize: theme.rem(0.82) },
  far: { opacity: 0.45, fontSize: theme.rem(0.7) }
}))
