import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { HIDE_MOTION, SHOW_MOTION } from './presenceMotion'

export interface CrossFadeProps {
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
   * clips what reaches past it.
   */
  align?: 'stretch' | 'center'
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}

interface Layer {
  id: number
  node: React.ReactNode
}

/**
 * Children that change their words in place. When `change` does, the ones
 * last drawn are laid over the new, out of the layout and hidden from a
 * screen reader, and fade out from where they stand as the new fade in. It
 * never sizes anything: a `Reveal resizes` around it eases a new height. A
 * fade alone, so Reduce Motion keeps it.
 */
export function CrossFade(props: CrossFadeProps): React.ReactElement {
  const { change, steady = false, align = 'stretch', style, children } = props
  const [held, setHeld] = useState<{
    change: string | number
    id: number
    leaving: Layer[]
  }>({ change, id: 0, leaving: [] })
  // What was drawn at the last commit, which goes when `change` does.
  const drawn = useRef(children)
  let now = held
  if (held.change !== change) {
    now = {
      change,
      id: held.id + 1,
      leaving: [{ id: held.id, node: drawn.current }, ...held.leaving]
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
    <View style={style}>
      {[{ id: now.id, node: children }, ...now.leaving].map((layer, at) => (
        <FadingLayer
          key={layer.id}
          id={layer.id}
          appears={layer.id > 0 && !steady}
          over={at === 0 ? undefined : styles[align]}
          onGone={gone}
        >
          {layer.node}
        </FadingLayer>
      ))}
    </View>
  )
}

/** Children that fade in as they are first drawn, and out once laid `over`. */
function FadingLayer(props: {
  id: number
  appears: boolean
  over: ViewStyle | undefined
  onGone: (id: number) => void
  children: React.ReactNode
}): React.ReactElement {
  const { id, appears, over, onGone } = props
  const leaving = over != null
  const opacity = useSharedValue(appears ? 0 : 1)
  useLayoutEffect(() => {
    if (leaving)
      opacity.value = withTiming(0, HIDE_MOTION, done => {
        if (done === true) scheduleOnRN(onGone, id)
      })
    else if (appears) opacity.value = withTiming(1, SHOW_MOTION)
  }, [leaving, appears, id, onGone, opacity])
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      aria-hidden={leaving}
      importantForAccessibility={leaving ? 'no-hide-descendants' : 'auto'}
      style={[over, leaving && styles.untouched, fade]}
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
  untouched: { pointerEvents: 'none' }
})
