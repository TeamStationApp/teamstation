import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react'
import {
  PixelRatio,
  Platform,
  type StyleProp,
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

import { useLeavingCopy } from './leavingCopy'
import { FADE_EASE, fromFirstFrame } from './presenceMotion'

/** One thing drawn, under the `id` that named it. */
interface Copy {
  id: string
  /** What it draws: its host's children, as last given while it was shown. */
  node: React.ReactNode
  /** Fades in as it is first drawn, rather than standing there at once. */
  enters: boolean
  /** Until when, with `hold`, it keeps its children as first drawn. */
  heldUntil: number
}

/** What the copy around it draws. */
const CopyNode = createContext<React.ReactNode>(null)

/**
 * A copy's contents. They come by context, past the copy's own memoized view,
 * so new children are drawn in the same commit as their host (a text field
 * in here never shows a value a keystroke old) and the view around them is
 * not drawn again.
 */
function Contents(): React.ReactElement {
  return <>{useContext(CopyNode)}</>
}

/** How long a copy takes to fade in, and the shorter way out. */
const FADE_IN_MS = 160
const FADE_OUT_MS = 120
/** A few frames more, before a fade in starts. */
const FRAMES_MS = 50

/**
 * A pixel more than a copy's width as laid out, for it to keep out of the
 * flow: the phones round that width to whole pixels, and one rounded down
 * would wrap its text. The web's needs none.
 */
const SPARE_PIXEL = Platform.OS === 'web' ? 0 : 1 / PixelRatio.get()

/**
 * A copy that fills the box is a whole page, with glass in it, such as a tab
 * strip's pill. iOS never draws glass made under a transparent parent, not
 * even once that parent is opaque, so there the new page is never
 * transparent: it stands at once, and the old one fades out over it.
 */
const standsAtOnce = (fill: boolean): boolean => fill && Platform.OS === 'ios'

type Anchor = 'stretch' | 'start' | 'end' | 'topEnd' | 'center'

/**
 * A view's width as laid out. A browser reports it rounded: kept at that, its
 * words could wrap onto a line more or a line fewer as they leave.
 */
function widthOf(
  view: React.ComponentRef<typeof View> | null,
  reported: number
): number {
  if (Platform.OS !== 'web' || view == null) return reported
  const exact = Number.parseFloat(
    getComputedStyle(view as unknown as HTMLElement).width
  )
  return Number.isNaN(exact) ? reported : exact
}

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
  const { id, enters } = copy
  // Until it first fades it has no style of Reanimated's, which would be
  // worked out again in every commit of the page while the copy just stands.
  const fades = useRef(enters)
  if (leaving) fades.current = true
  const opacity = useSharedValue(enters ? 0 : 1)
  const headed = useRef(enters ? 0 : 1)
  // Its width as laid out in the flow, which it keeps out of it.
  const width = useRef<number | undefined>(undefined)
  const view = useRef<React.ComponentRef<typeof View>>(null)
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
  const outOfReach = useLeavingCopy(leaving)
  return (
    <Animated.View
      ref={view}
      {...outOfReach}
      pointerEvents={leaving ? 'none' : undefined}
      aria-hidden={leaving ? true : undefined}
      onLayout={event => {
        if (!leaving)
          width.current =
            widthOf(view.current, event.nativeEvent.layout.width) + SPARE_PIXEL
      }}
      style={[
        fill && (leaving ? OVER_ALL : FILL),
        leaving && !fill && OVER[anchor],
        leaving &&
          !fill &&
          anchor !== 'stretch' &&
          width.current != null && {
            width: width.current,
            ...(anchor === 'center' && { marginLeft: -width.current / 2 })
          },
        !enters && WHOLE,
        fades.current && fade
      ]}
    >
      <Contents />
    </Animated.View>
  )
})

/**
 * One thing taking another's place where it stands, without the box it sits
 * in growing while they cross: the new copy fades in in the flow while the
 * old one, drawn over it out of the flow (`position: 'absolute'`), fades out.
 * `id` names what is drawn; a new `id` starts the swap. The first draw stands
 * at once unless it `appear`s, and so on iOS does every copy that fills the
 * box (`standsAtOnce`).
 */
export function InPlaceFade({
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
   * whose label changes length; `topEnd`, for text in a `Reveal` that eases
   * its height, whose top edge holds still), or about its middle (`center`).
   */
  anchor?: Anchor
  /**
   * Holds a new copy as first drawn through its fade in, though its host
   * draws it again meanwhile: for words and pictures with nothing in them to
   * press, whose handlers would be held back with them.
   */
  hold?: boolean
  /**
   * Its copies fill it, for a body with `flex: 1` that scrolls inside; else
   * each is as tall as what it draws. On iOS a new one stands at once, under
   * the old one fading out.
   */
  fill?: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const now = Date.now()
  const drawn = (joins: boolean): Copy => {
    const enters = joins && !standsAtOnce(fill)
    return {
      id,
      node: children,
      enters,
      heldUntil: enters && hold ? now + FADE_IN_MS + FRAMES_MS : 0
    }
  }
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
  // The copy shown draws the children given now; one leaving, its last.
  if (now >= current.heldUntil) current.node = children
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
    <View style={fill ? [FILL, style] : style}>
      {shown.map((copy, index) => (
        <CopyNode.Provider key={copy.id} value={copy.node}>
          <FadingCopy
            copy={copy}
            leaving={index > 0}
            anchor={anchor}
            fill={fill}
            onGone={gone}
          />
        </CopyNode.Provider>
      ))}
    </View>
  )
}

/** How a copy that has always stood is drawn. */
const WHOLE: ViewStyle = { opacity: 1 }

const FILL: ViewStyle = { flex: 1 }
const OVER_ALL: ViewStyle = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0
}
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
  },
  topEnd: { position: 'absolute', top: 0, right: 0 },
  center: { position: 'absolute', top: 0, left: '50%' }
}
