import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef
} from 'react'
import {
  type LayoutChangeEvent,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT, FADE_OUT } from './presenceMotion'
import { useLeaving } from './Reveal'
import { useMotionPreference } from './useMotionPreference'

// As fast as what comes and goes in place fades (`FADE_IN`, `FADE_OUT`). The
// viewer's setting chose this motion already, so Reanimated's own reading of
// it must not skip it as well.
const SHOW = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const HIDE = {
  duration: 120,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

const same = (key: string): string => key

/** Whether what is drawn here goes with the whole drawing it is in. */
const Going = createContext(false)

/**
 * The `exiting` of a view that fades out in place as a render takes it away
 * (`FADE_OUT`), but none inside a drawing that `ReducedCrossFade` fades out:
 * that drawing fades it already, and on the web Reanimated would play its
 * exit once more as the drawing is taken away, as a copy of it at full
 * opacity over the page.
 */
export function useFadeOut(): typeof FADE_OUT | undefined {
  return useContext(Going) ? undefined : FADE_OUT
}

/**
 * With Reduce Motion on, what it holds is drawn anew when `shows` changes:
 * the old stays where it stood, out of the page's flow, and fades out over
 * the page as the new fades in where it stands. So a change of size inside it
 * never moves what it holds below at full opacity. With motion on it stands
 * as it is, and what it holds eases its own changes (`Reveal`), moving what
 * is below them.
 *
 * The old stays drawn as it was until it has faded, rather than going
 * through Reanimated's `exiting`: on the web that would also play the
 * `exiting` of every view inside it, each taken out of its place. Until it
 * has gone, it holds the page at its height, so a shorter new one never cuts
 * it short, and the views inside it give up their own `exiting`
 * (`useFadeOut`).
 */
export function ReducedCrossFade({
  shows,
  style,
  testID,
  children
}: {
  /**
   * What it shows, as a key: with Reduce Motion on, a change of it is a
   * cross-fade.
   */
  shows: string
  style?: StyleProp<ViewStyle>
  /** The one on show, not one that goes. */
  testID?: string
  children: React.ReactNode
}): React.ReactElement {
  const reduced = useMotionPreference(true)
  const key = reduced ? `reduced ${shows}` : 'moving'
  const keys = useMemo(() => [key], [key])
  const { entries, gone } = useLeaving(keys, same)
  // What each drawn one holds: the one on show its children now, one that
  // goes what it held as it went.
  const held = useRef(new Map<string, React.ReactNode>())
  held.current.set(key, children)
  for (const drawn of [...held.current.keys()])
    if (!entries.some(entry => entry.key === drawn)) held.current.delete(drawn)
  // As tall as it stood when one began to go, until every one going has
  // gone: the one going is out of the page's flow, and a shorter one coming
  // would otherwise cut it to its own height at full opacity.
  const height = useRef<number | undefined>(undefined)
  const hold = useRef<number | undefined>(undefined)
  hold.current = entries.some(entry => !entry.shown)
    ? Math.max(hold.current ?? 0, height.current ?? 0)
    : undefined
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    height.current = event.nativeEvent.layout.height
  }, [])
  return (
    <View
      onLayout={onLayout}
      style={hold.current == null ? undefined : { minHeight: hold.current }}
    >
      {entries.map(entry => (
        <Layer
          key={entry.key}
          shown={entry.shown}
          fresh={entry.fresh}
          onGone={() => {
            gone(entry.key)
          }}
          style={style}
          testID={entry.shown ? testID : undefined}
        >
          {held.current.get(entry.key)}
        </Layer>
      ))}
    </View>
  )
}

/**
 * One drawing of what it holds: on show, coming, or going. Its opacity is its
 * own throughout, on every platform, rather than Reanimated's `entering` as
 * well: the two would fight over it on the phones.
 */
function Layer({
  shown,
  fresh,
  onGone,
  style,
  testID,
  children
}: {
  shown: boolean
  /** Drawn after the first: it fades in. */
  fresh: boolean
  onGone: () => void
  style?: StyleProp<ViewStyle>
  testID?: string
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(fresh ? 0 : 1)
  const fading = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const ended = useRef(onGone)
  ended.current = onGone
  const end = useCallback(() => {
    ended.current()
  }, [])
  useEffect(() => {
    // From the frame after the one that first draws the change: a fade timed
    // from this commit would spend itself while that frame lays out the new
    // drawing, a whole box score of tables, and show only its end.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        // On show again while it went, it comes back from where it was.
        if (shown) opacity.value = withTiming(1, SHOW)
        else
          opacity.value = withTiming(0, HIDE, done => {
            if (done === true) scheduleOnRN(end)
          })
      })
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [shown, opacity, end])
  return (
    <Animated.View
      aria-hidden={!shown}
      testID={testID}
      style={[style, !shown && styles.going, fading]}
    >
      <Going.Provider value={!shown}>{children}</Going.Provider>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  // Where it stood, over what takes its place.
  going: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    pointerEvents: 'none'
  }
})
