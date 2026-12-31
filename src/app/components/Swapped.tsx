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

import { EASE_OUT } from './presenceMotion'
import { Reveal } from './Reveal'

// Fades alone, which Reduce Motion keeps: as long as `FADE_IN` and
// `FADE_OUT`, which a sheet's own content cannot use. In a browser Reanimated
// draws a view on its way out where the view was last rendered, and again
// after the modal around it has gone.
const COME = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const GO = { duration: 120, easing: EASE_OUT, reduceMotion: ReduceMotion.Never }

/** On around what has given way to the next (`useSwappedOut`). */
export const SwappedOut = createContext(false)

/** Whether what draws this has given way to the next: it does nothing more. */
export function useSwappedOut(): boolean {
  return useContext(SwappedOut)
}

interface Content {
  /** Which of the contents drawn here it is; a key may come back. */
  id: number
  children: React.ReactNode
}

interface SwappedProps {
  /** Names the content: a new one swaps it, the same one redraws it. */
  swapKey: string
  /** The content's own look: its gaps. */
  style?: StyleProp<ViewStyle>
  /** On while a press between its children goes to what it lies over. */
  letsThrough?: boolean
  children: React.ReactNode
}

/**
 * One content that gives way to the next: with a new `swapKey` the old fades
 * out where it stood, over the new as it fades in, and the height eases from
 * the old one's to the new one's. The first content stands at once: it comes
 * with what it is drawn in. With Reduce Motion on, only the fades play.
 */
export function Swapped(
  props: Omit<SwappedProps, 'letsThrough'>
): React.ReactElement {
  return (
    <Reveal resizes>
      <CrossFade {...props} />
    </Reveal>
  )
}

/** `Swapped`'s fades alone, its height left to what holds it. */
export function CrossFade({
  swapKey,
  style,
  letsThrough = false,
  children
}: SwappedProps): React.ReactElement {
  const [{ key, id, leaving }, setDrawn] = useState<{
    key: string
    id: number
    leaving: Content[]
  }>({ key: swapKey, id: 0, leaving: [] })
  // The content as it was last drawn, for it to leave as.
  const last = useRef(children)
  if (key !== swapKey)
    setDrawn({
      key: swapKey,
      id: id + 1,
      leaving: [...leaving, { id, children: last.current }]
    })
  else last.current = children
  const gone = useCallback((which: number) => {
    setDrawn(drawn => ({
      ...drawn,
      leaving: drawn.leaving.filter(content => content.id !== which)
    }))
  }, [])
  return (
    <View pointerEvents={letsThrough ? 'box-none' : undefined}>
      {[...leaving, { id, children }].map(content => (
        <Layer
          key={content.id}
          id={content.id}
          leaving={content.id !== id}
          style={style}
          letsThrough={letsThrough}
          onGone={gone}
        >
          {content.children}
        </Layer>
      ))}
    </View>
  )
}

/** One content, fading in unless it is the first, and out once it leaves. */
function Layer({
  id,
  leaving,
  style,
  letsThrough,
  onGone,
  children
}: {
  id: number
  leaving: boolean
  style?: StyleProp<ViewStyle>
  letsThrough: boolean
  onGone: (id: number) => void
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(id === 0 ? 1 : 0)
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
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
      aria-hidden={leaving}
      pointerEvents={letsThrough && !leaving ? 'box-none' : undefined}
      style={[
        style,
        leaving && {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          pointerEvents: 'none'
        },
        faded
      ]}
    >
      <SwappedOut.Provider value={leaving}>{children}</SwappedOut.Provider>
    </Animated.View>
  )
}
