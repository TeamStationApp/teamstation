import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { FADE_EASE, fromFirstFrame } from './presenceMotion'

/** What a copy's contents draw, and who to tell when it changes. */
interface Source {
  node: React.ReactNode
  listeners: Set<() => void>
}

/** One thing drawn, under the `id` that named it. */
interface Copy {
  id: string
  source: Source
  /** Fades in as it is first drawn, rather than standing there at once. */
  enters: boolean
  /** Until when, with `hold`, it keeps its children as first drawn. */
  heldUntil: number
}

/** A copy's contents: its source's children, drawn again as they change. */
function Latest({ source }: { source: Source }): React.ReactElement {
  const [, redraw] = useState(0)
  useLayoutEffect(() => {
    const listener = (): void => {
      redraw(count => count + 1)
    }
    source.listeners.add(listener)
    return () => {
      source.listeners.delete(listener)
    }
  }, [source])
  return <>{source.node}</>
}

/** How long a copy takes to fade in, and the shorter way out. */
export const FADE_IN_MS = 160
const FADE_OUT_MS = 120
/** A few frames more, before a fade in starts. */
const FRAMES_MS = 50

type Anchor = 'stretch' | 'start' | 'end'

/**
 * One copy's view, the same one from its first draw until it has faded out:
 * in the flow while it is the one shown, then over the new copy, out of the
 * flow, as it leaves. Its opacity is its own shared value, so its fade goes
 * on from where it stands however its host moves, scrolls or draws again, and
 * a copy called back while it leaves comes back from where it had faded to.
 */
const FadingCopy = React.memo(function FadingCopy({
  copy,
  leaving,
  anchor,
  fill,
  onGone
}: {
  copy: Copy
  leaving: boolean
  anchor: Anchor
  fill: boolean
  onGone: (id: string) => void
}): React.ReactElement {
  const { id, source, enters } = copy
  const opacity = useSharedValue(enters ? 0 : 1)
  const headed = useRef(enters ? 0 : 1)
  // Its width as laid out in the flow, which it keeps out of it.
  const width = useRef<number | undefined>(undefined)
  useEffect(() => {
    const to = leaving ? 0 : 1
    if (headed.current === to) return
    headed.current = to
    // From the same frame as the `Reveal`s that move in this render.
    opacity.value = fromFirstFrame(
      withTiming(
        to,
        {
          duration: leaving ? FADE_OUT_MS : FADE_IN_MS,
          easing: FADE_EASE,
          // The viewer's Reduce Motion setting keeps a fade.
          reduceMotion: ReduceMotion.Never
        },
        finished => {
          if (finished === true && leaving) scheduleOnRN(onGone, id)
        }
      )
    )
  }, [leaving, opacity, onGone, id])
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      pointerEvents={leaving ? 'none' : undefined}
      aria-hidden={leaving ? true : undefined}
      {...(leaving ? UNREACHABLE : {})}
      onLayout={event => {
        if (!leaving) width.current = event.nativeEvent.layout.width
      }}
      style={[
        fill && FILLS,
        leaving && OVER[anchor],
        leaving && fill && TO_FOOT,
        leaving &&
          anchor !== 'stretch' &&
          width.current != null && { width: width.current },
        fade
      ]}
    >
      <Latest source={source} />
    </Animated.View>
  )
})

/**
 * One thing taking another's place where it stands, without the box it sits
 * in growing while they cross: the new copy fades in in the flow while the
 * old one, drawn over it out of the flow (`position: 'absolute'`), fades out.
 * `id` names what is drawn; a new `id` starts the swap. The first draw stands
 * at once unless it `appear`s.
 */
export function CrossFade({
  id,
  appear = false,
  anchor = 'stretch',
  hold = false,
  fill = false,
  style,
  children
}: {
  id: string
  /** Fades in as it is first drawn too, rather than standing there at once. */
  appear?: boolean
  /**
   * Where the old copy is drawn over the new: across the box (`stretch`, for
   * text that wraps to the box), or at its leading or trailing edge at its
   * own width (`start`, for text whose box changes width; `end`, for a button
   * whose label changes length).
   */
  anchor?: Anchor
  /**
   * Holds a new copy as first drawn through its fade in, though its host
   * draws it again meanwhile: for words and pictures with nothing in them to
   * press, whose handlers would be held back with them.
   */
  hold?: boolean
  /** Each copy is as tall as the box, whose height its `style` gives it. */
  fill?: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const now = Date.now()
  const drawn = (enters: boolean): Copy => ({
    id,
    source: { node: children, listeners: new Set() },
    enters,
    heldUntil: enters && hold ? now + FADE_IN_MS + FRAMES_MS : 0
  })
  // The copy shown, then those leaving over it, the last to go first.
  const [copies, setCopies] = useState<Copy[]>(() => [drawn(appear)])
  let shown = copies
  if (copies[0].id !== id) {
    // One still leaving comes back as it was.
    const back = copies.find(copy => copy.id === id)
    shown = [back ?? drawn(true), ...copies.filter(copy => copy !== back)]
    setCopies(shown)
  }
  const current = shown[0]
  const gone = useCallback((left: string) => {
    setCopies(list =>
      list.filter((copy, index) => index === 0 || copy.id !== left)
    )
  }, [])
  // Hands the children drawn now to the copy's contents, before paint: the
  // view around them is not drawn again.
  useLayoutEffect(() => {
    const { source } = current
    if (now < current.heldUntil || source.node === children) return
    source.node = children
    for (const listener of source.listeners) listener()
  })
  // Draws again once the fade is over, for children held back through it.
  const [, redraw] = useState(0)
  useEffect(() => {
    const wait = current.heldUntil - Date.now()
    if (wait <= 0) return
    const timer = setTimeout(() => {
      redraw(count => count + 1)
    }, wait)
    return () => {
      clearTimeout(timer)
    }
  }, [current])
  return (
    <View style={style}>
      {shown.map((copy, index) => (
        <FadingCopy
          key={copy.id}
          copy={copy}
          leaving={index > 0}
          anchor={anchor}
          fill={fill}
          onGone={gone}
        />
      ))}
    </View>
  )
}

/**
 * On the web, no key reaches what is leaving, and it gives up the focus: a
 * field may still be in it. Native has no such prop.
 */
const UNREACHABLE: Record<string, boolean> =
  Platform.OS === 'web' ? { inert: true } : {}
const FILLS: ViewStyle = { flex: 1 }
const TO_FOOT: ViewStyle = { bottom: 0 }
const OVER: Record<Anchor, ViewStyle> = {
  stretch: { position: 'absolute', top: 0, left: 0, right: 0 },
  start: { position: 'absolute', top: 0, left: 0 },
  // Midway down, as its row holds the box: a line stays where it stood when
  // what takes its place is two.
  end: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    justifyContent: 'center'
  }
}
