import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  PixelRatio,
  Platform,
  type StyleProp,
  type View,
  type ViewStyle
} from 'react-native'
import {
  type AnimatedStyle,
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { EASE_OUT, SIZE_EASE } from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'

// The motion picks itself from the viewer's setting, so Reanimated must not
// skip it as well. A card moves as the rows beside it do (`Reveal`).
export const MOVE = {
  duration: 220,
  easing: SIZE_EASE,
  reduceMotion: ReduceMotion.Never
}
export const FADE = { ...MOVE, duration: 160, easing: EASE_OUT }

type ViewRef = RefObject<React.ComponentRef<typeof View> | null>

export interface SettledList {
  /** What the cards' places are told from, so a scroll moves none of them. */
  list: ViewRef
  /**
   * This change of the list settles at once: a drop, which lands in the
   * space the drag held open for it.
   */
  atOnce: boolean
}

/** The list the cards inside it settle in; outside one, no card moves. */
export const SettledListContext = createContext<SettledList | null>(null)

/**
 * Whether the list around a card eases it to its place whenever a change moves
 * it. `RosterDrag` then leaves a keyboard drop's move to the list: moved by
 * both, a card would set off from twice as far away.
 */
export const useListEasesCards = (): boolean =>
  useContext(SettledListContext) != null

/** Where a view stands in its list as it is drawn now, its move included. */
export function placeIn(
  view: React.ComponentRef<typeof View> | null,
  list: React.ComponentRef<typeof View> | null
): { x: number; y: number } | undefined {
  if (view == null || list == null) return undefined
  const box = (view as unknown as HTMLElement).getBoundingClientRect()
  // Not laid out: its list is hidden.
  if (box.width === 0 && box.height === 0) return undefined
  const from = (list as unknown as HTMLElement).getBoundingClientRect()
  return { x: box.x - from.x, y: box.y - from.y }
}

/** How far from its place a card is laid out, as its own commit draws it. */
export interface SettledOffset {
  left: number
  top: number
}
export const NO_OFFSET: SettledOffset = { left: 0, top: 0 }

/** Both parts of a move; a card that never moved has the easing alone. */
export const settledStyle = (
  offset: SettledOffset,
  easing: AnimatedStyle<ViewStyle> | undefined
): SettledCard['style'] => (offset === NO_OFFSET ? easing : [offset, easing])

export interface SettledCard {
  measured: ViewRef
  /** The card's whole move, for its own view. */
  style: StyleProp<AnimatedStyle<ViewStyle>>
  /**
   * The same move's two parts, for another view that makes it too: it draws
   * `offset` in a state of its own, which it puts in `followers` to be told
   * each new one in the commit that moves the card, and `easing` with it. On
   * the web the offset stays zero, and such a view copies what the move wrote
   * on the card itself.
   */
  offset: SettledOffset
  easing: AnimatedStyle<ViewStyle>
  followers: Set<(offset: SettledOffset) => void>
  /** Ends the move at once: a drag has begun. */
  end: () => void
}

/**
 * Eases one card of a list to its place whenever a change of the list moves
 * it, on both axes, from where it was last seen, part-way through an earlier
 * move included. A card that comes stands in its place, and what comes and
 * goes is for `Reveal`. With Reduce Motion on, a card that moved fades in
 * where it now stands.
 *
 * `measured` goes on a view the card's `style` is on or inside; both take
 * one card's row in two panes alike (the Plan tab).
 *
 * On the web a move is a translation alone, written straight into the commit
 * that makes it and eased to zero: at rest a card is laid out where it is drawn,
 * which is what Safari tells assistive technology of it.
 *
 * On a phone the card is drawn `offset` from its place, plus an eased
 * translation. Its UI thread hears of a shared value only after it has drawn the
 * commit that set it, so a translation alone would show the card in its new
 * place for a frame before the move began. The offset is plain style, set
 * before that commit is drawn and drawn with it: it takes up the whole change
 * of place, whatever the translation then is. The translation eases to its
 * negative and stays there. Neither is put back to zero at rest, as the two
 * could not be in one frame.
 */
export function useSettledCards({
  still = false
}: { still?: boolean } = {}): SettledCard {
  const list = useContext(SettledListContext)
  const measured = useRef<React.ComponentRef<typeof View>>(null)
  const reduced = useMotionPreference(true)
  const [offset, setOffset] = useState(NO_OFFSET)
  const drawn = useRef(offset)
  const followers = useRef(new Set<(offset: SettledOffset) => void>()).current
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  const opacity = useSharedValue(1)
  // Where the card stands on the screen as this change is drawn, before the
  // commit moves it: what has shrunk or grown above it since the last one
  // has moved it already.
  const moves = list != null && !still
  const seen = moves ? placeIn(measured.current, list.list.current) : undefined
  const end = useCallback(() => {
    const to = { x: 0 - drawn.current.left, y: 0 - drawn.current.top }
    cancelAnimation(x)
    cancelAnimation(y)
    x.value = to.x
    y.value = to.y
    // On the web, what Reanimated is given now it draws in its next frame, and
    // a drag measures the card before that.
    const node = measured.current as unknown as HTMLElement | null
    if (Platform.OS === 'web' && node != null)
      node.style.transform = `translateX(${to.x}px) translateY(${to.y}px)`
  }, [x, y])
  // It sees after every commit whether that moved the card.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (drawn.current !== offset) {
      // The commit that carries a move's offset, drawn as one with the change
      // that made it. The card stands where it was seen.
      drawn.current = offset
      const to = { x: 0 - offset.left, y: 0 - offset.top }
      if (reduced) {
        // All in one frame of the UI thread: it goes from there as it hides.
        x.value = to.x
        y.value = to.y
        opacity.value = 0
        opacity.value = withTiming(1, FADE)
        return
      }
      x.value = withTiming(to.x, MOVE)
      y.value = withTiming(to.y, MOVE)
      return
    }
    if (!moves || seen == null) return
    const now = placeIn(measured.current, list.list.current)
    if (now == null) return
    // Both places were read with the move it is on drawn into them.
    const by = { x: seen.x - now.x, y: seen.y - now.y }
    if (Math.abs(by.x) < 0.5 && Math.abs(by.y) < 0.5) return
    if (list.atOnce) {
      end()
      return
    }
    if (Platform.OS === 'web') {
      const node = measured.current as unknown as HTMLElement
      // What Reanimated is given now it draws in its next frame: the commit
      // itself is drawn as this leaves the card.
      if (reduced) {
        end()
        node.style.opacity = '0'
        opacity.value = 0
        opacity.value = withTiming(1, FADE)
        return
      }
      const from = { x: by.x + x.value, y: by.y + y.value }
      node.style.transform = `translateX(${from.x}px) translateY(${from.y}px)`
      x.value = from.x
      y.value = from.y
      x.value = withTiming(0, MOVE)
      y.value = withTiming(0, MOVE)
      return
    }
    // On the pixels a phone rounds a layout to, so that the translation takes
    // it back to its place exactly.
    const next = {
      left: PixelRatio.roundToNearestPixel(offset.left + by.x),
      top: PixelRatio.roundToNearestPixel(offset.top + by.y)
    }
    // Drawn once more, by the branch above, which sets none.
    setOffset(next)
    for (const follow of followers) follow(next)
  })
  const easing = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateX: x.value }, { translateY: y.value }]
  }))
  return {
    measured,
    style: settledStyle(offset, easing),
    offset,
    easing,
    followers,
    end
  }
}
