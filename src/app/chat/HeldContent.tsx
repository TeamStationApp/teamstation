import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  Platform,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'

import { RevealAtRest, useRevealAtRest } from '../components/Reveal'
import { type ChatHold, type HoldDoubt, holdShows } from './chatHold'

/**
 * What the engine may be withholding (words, names, media drawn from a chat's
 * messages, pins and typing) is out of sight while the chat is read again. A
 * piece says which view it was drawn from, by that view's number, and shows
 * only while the engine answers exactly that number. So one that the screen
 * keeps for its exit, or that a list draws again a render late, stays hidden
 * with no rule of its own.
 */

/** How long what is hidden takes to fade out, and in again. */
export const HOLD_FADE_MS = 75

/**
 * What comes back waits for the page to be laid out with it: the list draws
 * its rows, measures them and scrolls over a few frames.
 */
const LAID_OUT_MS = 50

/** How long after a hold's end the list may take to draw a row it brought. */
const LATE_ROW_MS = 500

/**
 * At an even pace, as the browser's: over so few frames, one that eases to a
 * stop has all but ended in its first.
 */
const FADE = {
  duration: HOLD_FADE_MS,
  easing: Easing.linear,
  reduceMotion: ReduceMotion.Never
}

const onWeb = (): boolean => Platform.OS === 'web'

const HeldShown = createContext(true)

/** Whether the content around this shows: false from the render it hides in. */
export function useHeldShown(): boolean {
  return useContext(HeldShown)
}

/** A piece of what was drawn from one view, in one render. */
interface Piece {
  shown: boolean
  /** Hidden, it is on its way out by the fade; otherwise it is out already. */
  fades: boolean
  /** It has been hidden since it was first drawn. */
  hid: boolean
  /** What changes inside it plays nothing. */
  rests: boolean
}

function usePiece(
  doubt: HoldDoubt,
  from: number | undefined,
  front: () => boolean
): Piece {
  const shown = holdShows(doubt, from)
  const last = useRef({ shown, fades: false, hid: !shown })
  if (last.current.shown !== shown) {
    // It fades out only before someone who is looking at it.
    last.current = { shown, fades: !shown && front(), hid: true }
  }
  // The new view's turn: what is left of an older one is not seen again.
  if (!shown && doubt !== undefined) last.current.fades = false
  const [settled, setSettled] = useState(shown)
  useEffect(() => {
    setSettled(shown)
  }, [shown])
  const { fades, hid } = last.current
  // The render that ends the hold is made at rest too: what goes in it plays
  // the exit it was last given, which was none.
  return { shown, fades, hid, rests: !shown || !settled }
}

/** What a piece tells what is inside it. */
function Held(props: {
  piece: Piece
  children: React.ReactNode
}): React.ReactElement {
  const rests = useRevealAtRest() || props.piece.rests
  return (
    <HeldShown.Provider value={props.piece.shown}>
      <RevealAtRest.Provider value={rests}>
        {props.children}
      </RevealAtRest.Provider>
    </HeldShown.Provider>
  )
}

/** On the web the fade is the browser's own, on the view that hides. */
function webStyle(piece: Piece): StyleProp<ViewStyle> {
  if (!piece.hid) return undefined
  if (piece.shown) return [styles.shown, styles.fades, styles.waits]
  return [styles.hidden, piece.fades && styles.fades]
}

const untouched = { pointerEvents: 'none' as const }

/** Content drawn from the messages, pins or typing of a conversation. */
export function HeldContent(props: {
  hold: ChatHold
  /** The number of the view it was drawn from. */
  from: number | undefined
  style?: StyleProp<ViewStyle>
  testID?: string
  children: React.ReactNode
}): React.ReactElement {
  const { hold, from, style, testID, children } = props
  const doubt = useSyncExternalStore(hold.subscribe, hold.current, hold.current)
  const piece = usePiece(doubt, from, hold.front)
  const [web] = useState(onWeb)
  const { shown, fades } = piece
  const hides = { 'aria-hidden': !shown, testID }
  if (web)
    return (
      <View {...hides} style={[style, webStyle(piece), !shown && untouched]}>
        <Held piece={piece}>{children}</Held>
      </View>
    )
  return (
    <Fading shown={shown} fades={fades}>
      {/* The hiding is a plain style on a view that no animation drives. */}
      <View
        {...hides}
        style={[
          style,
          !shown && untouched,
          { opacity: shown || fades ? 1 : 0 }
        ]}
      >
        <Held piece={piece}>{children}</Held>
      </View>
    </Fading>
  )
}

const fadeIn = (): number =>
  withDelay(LAID_OUT_MS, withTiming(1, FADE), ReduceMotion.Never)

function Fading(props: {
  shown: boolean
  fades: boolean
  children: React.ReactNode
}): React.ReactElement {
  const { shown, fades, children } = props
  const opacity = useSharedValue(shown ? 1 : 0)
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const was = useRef(shown)
  useLayoutEffect(() => {
    if (was.current === shown) return
    was.current = shown
    if (shown) opacity.value = fadeIn()
    else opacity.value = fades ? withTiming(0, FADE) : 0
  }, [shown, fades, opacity])
  return <Animated.View style={animated}>{children}</Animated.View>
}

/**
 * The hold as the rows of a history have it: read once, by their screen, and
 * faded by one value that they share. A row adds nothing of its own.
 */
export interface HeldRows {
  doubt: HoldDoubt
  front: () => boolean
  /** When the last hold ended. */
  endedAt: React.RefObject<number>
  fade: ReturnType<typeof useAnimatedStyle>
}

const HeldRowsContext = createContext<HeldRows | undefined>(undefined)
export const HeldRowsProvider = HeldRowsContext.Provider

/** The hold on the rows of a screen that draws the view numbered `from`. */
export function useHeldRows(
  hold: ChatHold,
  doubt: HoldDoubt,
  from: number | undefined
): HeldRows {
  const shown = holdShows(doubt, from)
  const opacity = useSharedValue(shown ? 1 : 0)
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const endedAt = useRef(0)
  const was = useRef(shown)
  if (shown && !was.current) endedAt.current = Date.now()
  useLayoutEffect(() => {
    if (was.current === shown) return
    was.current = shown
    if (onWeb()) return
    if (!shown) {
      opacity.value = hold.front() ? withTiming(0, FADE) : 0
      return
    }
    opacity.value = fadeIn()
  }, [shown, hold, opacity])
  return useMemo(
    () => ({ doubt, front: hold.front, endedAt, fade }),
    [doubt, hold, fade]
  )
}

/**
 * A row's outer view, hidden with the rest while the chat is read again. Its
 * children are given the plain style of the view inside it, which hides what
 * the shared fade does not.
 */
export function HeldRow(props: {
  from: number | undefined
  style: StyleProp<ViewStyle>
  children: (hides: StyleProp<ViewStyle>) => React.ReactNode
}): React.ReactElement {
  const { from, style, children } = props
  const [web] = useState(onWeb)
  const rows = useContext(HeldRowsContext)
  const piece = usePiece(
    rows == null ? null : rows.doubt,
    from,
    rows?.front ?? never
  )
  const { shown, fades } = piece
  // One that a hold's end has brought fades in with the others.
  const [late] = useState(
    () => shown && Date.now() - (rows?.endedAt.current ?? 0) < LATE_ROW_MS
  )
  // On a phone the shared fade reaches it a moment after it is first drawn.
  const [reached, setReached] = useState(!late)
  useEffect(() => {
    setReached(true)
  }, [])
  if (web)
    return (
      <View
        aria-hidden={!shown || undefined}
        style={[
          style,
          late && !piece.hid ? styles.comes : webStyle(piece),
          !shown && untouched
        ]}
      >
        <Held piece={piece}>{children(undefined)}</Held>
      </View>
    )
  return (
    <Animated.View
      aria-hidden={!shown || undefined}
      style={[style, !shown && untouched, rows?.fade]}
    >
      <Held piece={piece}>
        {children(reached && (shown || fades) ? undefined : styles.hidden)}
      </Held>
    </Animated.View>
  )
}
const never = (): boolean => false

const fadeTiming = {
  transitionProperty: 'opacity',
  transitionDuration: `${HOLD_FADE_MS}ms`,
  transitionTimingFunction: 'linear'
}
const comesKeyframes = {
  animationKeyframes: [{ from: { opacity: 0 }, to: { opacity: 1 } }],
  animationDuration: `${HOLD_FADE_MS}ms`,
  animationDelay: `${LAID_OUT_MS}ms`,
  animationFillMode: 'backwards',
  animationTimingFunction: 'linear'
}
const styles = StyleSheet.create({
  shown: { opacity: 1 },
  hidden: { opacity: 0 },
  // The browser's own, which React Native's types do not have.
  fades: fadeTiming as unknown as ViewStyle,
  waits: { transitionDelay: `${LAID_OUT_MS}ms` } as unknown as ViewStyle,
  comes: comesKeyframes as unknown as ViewStyle
})
