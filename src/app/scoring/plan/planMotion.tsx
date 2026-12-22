import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { EASE_OUT } from '../../components/presenceMotion'

// Fades alone, which Reduce Motion keeps.
const COME = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const GO = { ...COME, duration: 120 }

/**
 * On around a row, a name or a value on its way out: what draws it takes no
 * drop and answers nothing more.
 */
export const LeavingContext = createContext(false)
export const useIsLeaving = (): boolean => useContext(LeavingContext)

interface Content {
  id: number
  /** Stood there at once, so nothing of it is animated until it leaves. */
  stood: boolean
  children: React.ReactNode
}

/**
 * One content of a fixed box that gives way to the next: with a new
 * `swapKey` the old fades out where it stands as the new fades in. What has
 * never changed is an ordinary view, so a sheet of cells costs no animation
 * until one of them changes.
 */
export function CrossFade({
  swapKey,
  atOnce = false,
  blank = false,
  style,
  children
}: {
  swapKey: string
  /** The new content stands at once, and the old goes at once. */
  atOnce?: boolean
  /** The content draws nothing: only what it takes over from fades. */
  blank?: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const [{ key, id, stood, leaving }, setDrawn] = useState<{
    key: string
    id: number
    stood: boolean
    leaving: Content[]
  }>({ key: swapKey, id: 0, stood: true, leaving: [] })
  const wasBlank = useRef(blank)
  // The content as it was last drawn, for it to leave as.
  const last = useRef(children)
  if (key !== swapKey)
    setDrawn({
      key: swapKey,
      id: id + 1,
      stood: atOnce || blank,
      leaving: atOnce
        ? []
        : wasBlank.current
          ? leaving
          : [...leaving, { id, stood, children: last.current }]
    })
  else {
    last.current = children
    wasBlank.current = blank
  }
  const gone = useCallback((which: number) => {
    setDrawn(drawn => ({
      ...drawn,
      leaving: drawn.leaving.filter(content => content.id !== which)
    }))
  }, [])
  return (
    <>
      {/* The one that stays is first, for whoever looks the box up. */}
      {[{ id, stood, children }, ...leaving].map(content => {
        const goes = content.id !== id
        return content.stood && !goes ? (
          <View key={content.id} style={style}>
            {content.children}
          </View>
        ) : (
          <FadingLayer
            key={content.id}
            id={content.id}
            from={content.stood ? 1 : 0}
            leaving={goes}
            style={style}
            onGone={gone}
          >
            {content.children}
          </FadingLayer>
        )
      })}
    </>
  )
}

function FadingLayer({
  id,
  from,
  leaving,
  style,
  onGone,
  children
}: {
  id: number
  from: number
  leaving: boolean
  style?: StyleProp<ViewStyle>
  onGone: (id: number) => void
  children?: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(from)
  useLayoutEffect(() => {
    opacity.value = leaving
      ? withTiming(0, GO, done => {
          if (done === true) scheduleOnRN(onGone, id)
        })
      : withTiming(1, COME)
  }, [leaving, opacity, onGone, id])
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      aria-hidden={leaving}
      style={[
        style,
        leaving && {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          pointerEvents: 'none'
        },
        faded
      ]}
    >
      <LeavingContext.Provider value={leaving}>
        {children}
      </LeavingContext.Provider>
    </Animated.View>
  )
}

/**
 * A mark drawn over a fixed box (a row's fill, a heading's rule) that fades
 * in and out. While it is off nothing is drawn, or animated.
 */
export function FadeMark({
  shown,
  style
}: {
  shown: boolean
  style: ViewStyle
}): React.ReactElement | null {
  const [out, setOut] = useState(!shown)
  const first = useRef(shown)
  if (shown && out) setOut(false)
  const gone = useCallback(() => {
    first.current = false
    setOut(true)
  }, [])
  if (!shown && out) return null
  return (
    <FadingLayer
      id={0}
      from={first.current ? 1 : 0}
      leaving={!shown}
      style={{ position: 'absolute', pointerEvents: 'none', ...style }}
      onGone={gone}
    />
  )
}
