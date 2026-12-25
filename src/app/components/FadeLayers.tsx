import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  type AnimatedStyle,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT } from './presenceMotion'
import { SwappedOut, useSwappedOut } from './Swapped'

// Fades alone, which Reduce Motion keeps; not `FADE_IN` and `FADE_OUT`, for
// the reason `Swapped` gives.
const COME = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const GO = { ...COME, duration: 120 }

interface Content {
  /** Which of the contents drawn here it is; a key may come back. */
  id: number
  children: React.ReactNode
}

/**
 * The contents on their way out as `layerKey` changes, each as it was last
 * drawn, and which one is on show.
 */
function useOutgoing(
  layerKey: string | null,
  children: React.ReactNode,
  atOnce: boolean
): { id: number; leaving: Content[]; gone: (id: number) => void } {
  const [{ key, id, leaving }, setDrawn] = useState<{
    key: string | null
    id: number
    leaving: Content[]
  }>({ key: layerKey, id: 0, leaving: [] })
  const last = useRef(children)
  if (key !== layerKey)
    setDrawn({
      key: layerKey,
      id: id + 1,
      leaving:
        key == null || atOnce
          ? leaving
          : [...leaving, { id, children: last.current }]
    })
  else last.current = children
  const gone = useCallback((which: number) => {
    setDrawn(drawn => ({
      ...drawn,
      leaving: drawn.leaving.filter(content => content.id !== which)
    }))
  }, [])
  return { id, leaving, gone }
}

/**
 * Contents that take each other's place in one box, whose size is its own:
 * with a new `layerKey` the old fades out, taking no taps, as the new fades
 * in over the same place. With none (`null`) the box is empty. The first
 * content stands at once.
 */
export function FadeLayers({
  layerKey,
  style,
  testID,
  layerTestID,
  children
}: {
  layerKey: string | null
  /** The box's own size and place. */
  style?: StyleProp<ViewStyle>
  testID?: string
  /** On each layer: the one on show is the one that is not `aria-hidden`. */
  layerTestID?: string
  children?: React.ReactNode
}): React.ReactElement {
  const { id, leaving, gone } = useOutgoing(layerKey, children, false)
  const out = useSwappedOut()
  const layers = layerKey == null ? leaving : [...leaving, { id, children }]
  return (
    // It takes no taps of its own, for what an empty box lies over. As a
    // prop: a browser knows no such value in a style.
    <View
      testID={testID}
      pointerEvents={out ? 'none' : 'box-none'}
      style={style}
    >
      {layers.map(content => (
        <Layer
          key={content.id}
          id={content.id}
          testID={layerTestID}
          leaving={content.id !== id || layerKey == null}
          stands={content.id === 0}
          onGone={gone}
        >
          {content.children}
        </Layer>
      ))}
    </View>
  )
}

/**
 * What a view that changes at once looked like, fading out over it: put last
 * in the view, with a `layerKey` for its look and that look as `children`.
 * It takes no taps. A change made `atOnce` fades nothing.
 */
export function FadingOver({
  layerKey,
  atOnce = false,
  children
}: {
  layerKey: string
  atOnce?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const { leaving, gone } = useOutgoing(layerKey, children, atOnce)
  return (
    <>
      {leaving.map(content => (
        <Layer key={content.id} id={content.id} leaving stands onGone={gone}>
          {content.children}
        </Layer>
      ))}
    </>
  )
}

/** One content, fading in unless it stands, and out once it leaves. */
function Layer({
  id,
  testID,
  leaving,
  stands,
  onGone,
  children
}: {
  id: number
  testID?: string
  leaving: boolean
  /** On show as it is first drawn. */
  stands: boolean
  onGone: (id: number) => void
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(stands ? 1 : 0)
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  // Also inside another box's content that has given way.
  const out = useSwappedOut() || leaving
  useLayoutEffect(() => {
    if (!leaving) {
      opacity.value = withTiming(1, COME)
      return
    }
    opacity.value = withTiming(0, GO, done => {
      if (done === true) scheduleOnRN(onGone, id)
    })
  }, [leaving, opacity, onGone, id])
  return (
    <Animated.View
      testID={testID}
      aria-hidden={leaving}
      pointerEvents={out ? undefined : 'box-none'}
      style={[
        { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
        out && { pointerEvents: 'none' },
        faded
      ]}
    >
      <SwappedOut.Provider value={out}>{children}</SwappedOut.Provider>
    </Animated.View>
  )
}

/**
 * The fade of a view that stays mounted while it is not on show: its style,
 * and whether it has faded out (`away`), when it draws nothing, or is
 * hidden. What is on show as it is first drawn stands at once. While it is
 * not `shown` it must take no taps.
 */
export function useFade(shown: boolean): {
  faded: AnimatedStyle<ViewStyle>
  away: boolean
  /** How far it has come, from 0 to 1, for a move of its own beside the fade. */
  come: SharedValue<number>
} {
  const opacity = useSharedValue(shown ? 1 : 0)
  const [away, setAway] = useState(!shown)
  if (shown && away) setAway(false)
  const showing = useRef(shown)
  showing.current = shown
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const left = useCallback(() => {
    if (!showing.current) setAway(true)
  }, [])
  useLayoutEffect(() => {
    if (shown) opacity.value = withTiming(1, COME)
    else
      opacity.value = withTiming(0, GO, done => {
        if (done === true) scheduleOnRN(left)
      })
  }, [shown, opacity, left])
  return { faded, away, come: opacity }
}

/**
 * A layer of such a box that stays mounted while it is not on show, for what
 * it holds (a scroll position): it is hidden from taps and from a screen
 * reader at once, and leaves the page once it has faded.
 */
export function KeptLayer({
  shown,
  testID,
  children
}: {
  shown: boolean
  testID?: string
  children: React.ReactNode
}): React.ReactElement {
  const { faded, away } = useFade(shown)
  return (
    <Animated.View
      testID={testID}
      aria-hidden={!shown}
      style={[
        {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          display: away ? 'none' : 'flex'
        },
        !shown && { pointerEvents: 'none' },
        faded
      ]}
    >
      {children}
    </Animated.View>
  )
}

/** A control that fades in and out where it stands, its place kept. */
export function Fades({
  shown,
  children
}: {
  shown: boolean
  children: React.ReactNode
}): React.ReactElement | null {
  const { faded, away } = useFade(shown)
  if (away) return null
  return (
    <Animated.View
      aria-hidden={!shown}
      style={[!shown && { pointerEvents: 'none' }, faded]}
    >
      {children}
    </Animated.View>
  )
}
