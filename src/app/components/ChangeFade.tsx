import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { HIDE_MOTION, SHOW_MOTION } from './presenceMotion'

export interface ChangeFadeProps {
  /** Names what the children say: when it changes, the old ones fade out. */
  change: string | number
  /**
   * The new children stand from the first frame, the old ones fading off
   * them: for text whose words mostly stay, which would otherwise dim.
   */
  steady?: boolean
  /**
   * Where the old children lie over the new: across them (`stretch`), or
   * about their middle, at their own width (`center`), for a parent that
   * clips what reaches past it. With `fill` the old and the new both fill
   * the box, whose own `style` gives it its size.
   */
  align?: 'stretch' | 'center' | 'fill'
  /**
   * Stands as tall as it was until the old children have gone, for a parent
   * that would otherwise cut them off where shorter ones end.
   */
  holds?: boolean
  /**
   * What takes the old children's place is slow to put up, as a phone's video
   * is: they start to fade once it is, or their whole fade would pass behind
   * that work, unseen.
   */
  waits?: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}

interface Layer {
  id: number
  node: React.ReactNode
}

/**
 * Children that change their words in place, in one box of their own that a
 * parent can lay out (`CrossFade` fades whole parts of a layout that has no
 * such box). When `change` does, the ones last drawn are laid over the new,
 * out of the layout and hidden from a screen reader, and fade out from where
 * they stand as the new fade in. It eases no height: a `Reveal resizes`
 * around it does that. A fade alone, so Reduce Motion keeps it.
 */
export function ChangeFade(props: ChangeFadeProps): React.ReactElement {
  const { change, steady = false, align = 'stretch', holds = false } = props
  const { waits = false, style, children } = props
  const [held, setHeld] = useState<{
    change: string | number
    id: number
    leaving: Layer[]
    /** The height it had when `change` last did. */
    height?: number
  }>({ change, id: 0, leaving: [] })
  // What was drawn at the last commit, which goes when `change` does.
  const drawn = useRef(children)
  const height = useRef<number | undefined>(undefined)
  let now = held
  if (held.change !== change) {
    now = {
      change,
      id: held.id + 1,
      leaving: [{ id: held.id, node: drawn.current }, ...held.leaving],
      height: height.current
    }
    setHeld(now)
  }
  useLayoutEffect(() => {
    drawn.current = children
  })
  const gone = useCallback((id: number) => {
    setHeld(current => ({
      ...current,
      leaving: current.leaving.filter(layer => layer.id !== id)
    }))
  }, [])
  return (
    <View
      onLayout={
        holds
          ? (event: LayoutChangeEvent) => {
              height.current = event.nativeEvent.layout.height
            }
          : undefined
      }
      style={[
        style,
        holds && now.leaving.length > 0 && { minHeight: now.height }
      ]}
    >
      {[{ id: now.id, node: children }, ...now.leaving].map((layer, at) => (
        <FadingLayer
          key={layer.id}
          id={layer.id}
          appears={layer.id > 0 && !steady}
          leaving={at > 0}
          waits={waits}
          place={at > 0 || align === 'fill' ? styles[align] : undefined}
          onGone={gone}
        >
          {layer.node}
        </FadingLayer>
      ))}
    </View>
  )
}

/** Children that fade in as they are first drawn, and out once `leaving`. */
function FadingLayer(props: {
  id: number
  appears: boolean
  leaving: boolean
  waits: boolean
  place: ViewStyle | undefined
  onGone: (id: number) => void
  children: React.ReactNode
}): React.ReactElement {
  const { id, appears, leaving, waits, place, onGone } = props
  const opacity = useSharedValue(appears ? 0 : 1)
  useLayoutEffect(() => {
    if (leaving) {
      const leave = (): void => {
        'worklet'
        opacity.value = withTiming(0, HIDE_MOTION, done => {
          if (done === true) scheduleOnRN(onGone, id)
        })
      }
      if (!waits || Platform.OS === 'web') {
        leave()
        return
      }
      scheduleOnUI(() => {
        'worklet'
        // The first frame may be the one that put it up.
        requestAnimationFrame(() => {
          requestAnimationFrame(leave)
        })
      })
    } else if (appears) opacity.value = withTiming(1, SHOW_MOTION)
  }, [leaving, appears, waits, id, onGone, opacity])
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      aria-hidden={leaving}
      importantForAccessibility={leaving ? 'no-hide-descendants' : 'auto'}
      style={[place, leaving && styles.untouched, fade]}
    >
      {props.children}
    </Animated.View>
  )
}

/**
 * A lane about the middle of its box and far wider than it, in which words
 * lie centred at their own width: they never wrap, however narrow the box.
 */
export const CENTRE_LANE: ViewStyle = {
  position: 'absolute',
  top: 0,
  bottom: 0,
  left: -500,
  right: -500,
  alignItems: 'center',
  justifyContent: 'center'
}

const styles = StyleSheet.create({
  stretch: { position: 'absolute', top: 0, left: 0, right: 0 },
  center: CENTRE_LANE,
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  untouched: { pointerEvents: 'none' }
})
