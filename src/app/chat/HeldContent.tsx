import React, {
  createContext,
  useCallback,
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
import { leaveHidden } from './chatWebInteractions'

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

/** What a piece tells what is inside it. */
interface Around {
  /** As of this render. */
  shown: boolean
  /** As of now, asked of the engine. */
  shows: () => boolean
}
const HeldAround = createContext<Around>({ shown: true, shows: () => true })

/** Whether the content around this shows: false from the render it hides in. */
export function useHeldShown(): boolean {
  return useContext(HeldAround).shown
}

/**
 * Asks whether something of the content around this may be handed to another
 * app, the clipboard or a download at this moment: it is on show, by the
 * engine's own answer, and still in the page. Ask right before handing over,
 * after every step that takes time.
 */
export function useMayHandOver(): () => boolean {
  const now = useContext(HeldAround)
  const around = useRef(now)
  around.current = now
  const live = useRef(false)
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  return useCallback(
    () => live.current && around.current.shown && around.current.shows(),
    []
  )
}

/**
 * On the web, what hides is `inert`: opacity hides it from the eye alone, and
 * `aria-hidden` from nobody while the focus is in it. The keyboard, Copy and
 * Find then pass it by. The focus rests on the conversation meanwhile, not on
 * the page's start, and goes back to what had it if that shows again.
 */
const inertly = (shown: boolean): object => (shown ? {} : { inert: true })

function useFocusOutside(
  shown: boolean,
  rest: (() => unknown) | undefined
): void {
  const giveBack = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    if (!onWeb()) return
    if (!shown) giveBack.current = leaveHidden(rest?.())
    else {
      giveBack.current?.()
      giveBack.current = undefined
    }
  }, [shown, rest])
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

function Held(props: {
  piece: Piece
  from: number | undefined
  /** The engine's answer now. */
  current: () => HoldDoubt
  children: React.ReactNode
}): React.ReactElement {
  const { from, current } = props
  const { shown } = props.piece
  const rests = useRevealAtRest() || props.piece.rests
  const around = useMemo(
    () => ({ shown, shows: () => holdShows(current(), from) }),
    [shown, current, from]
  )
  return (
    <HeldAround.Provider value={around}>
      <RevealAtRest.Provider value={rests}>
        {props.children}
      </RevealAtRest.Provider>
    </HeldAround.Provider>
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
  useFocusOutside(shown, hold.rest)
  const hides = { 'aria-hidden': !shown, testID }
  const inside = (
    <Held piece={piece} from={from} current={hold.current}>
      {children}
    </Held>
  )
  if (web)
    return (
      <View
        {...hides}
        {...inertly(shown)}
        style={[style, webStyle(piece), !shown && untouched]}
      >
        {inside}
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
        {inside}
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
  current: () => HoldDoubt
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
  // Once for all the rows, which hide in the same commit.
  useFocusOutside(shown, hold.rest)
  return useMemo(
    () => ({
      doubt,
      current: hold.current,
      front: hold.front,
      endedAt,
      fade
    }),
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
        {...inertly(shown)}
        style={[
          style,
          late && !piece.hid ? styles.comes : webStyle(piece),
          !shown && untouched
        ]}
      >
        <Held piece={piece} from={from} current={rows?.current ?? nothing}>
          {children(undefined)}
        </Held>
      </View>
    )
  return (
    <Animated.View
      aria-hidden={!shown || undefined}
      style={[style, !shown && untouched, rows?.fade]}
    >
      <Held piece={piece} from={from} current={rows?.current ?? nothing}>
        {children(reached && (shown || fades) ? undefined : styles.hidden)}
      </Held>
    </Animated.View>
  )
}
const never = (): boolean => false
/** Outside a history no engine holds a row back. */
const nothing = (): null => null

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
