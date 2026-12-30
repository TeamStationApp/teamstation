import React, {
  createContext,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  type GestureResponderEvent,
  Keyboard,
  type LayoutChangeEvent,
  type NativeSyntheticEvent,
  PixelRatio,
  Platform,
  type ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  type View
} from 'react-native'
import Animated, {
  type AnimatedRef,
  makeMutable,
  scrollTo,
  setNativeProps,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollOffset,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { type Theme, useTheme } from '../theme/ThemeContext'
import { type Aim, partOf, placeFor } from './fieldPlace'
import { useHeaderSlot } from './headerSlot'
import { FIELD_ROOM_REM, KEYBOARD_GAP } from './keyboardGap'
import { ARRIVE_LATEST_MS, type FadeWith, pageFade, timing } from './pageFade'
import {
  headAround,
  type HeadNow,
  inPinnedBand,
  leading,
  scrolled as headAt
} from './pinnedHead'
import { EASE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

export type { FadeWith }

/**
 * A field no taller than this holds its foot, whatever was tapped in it:
 * `TextField`'s minimum height for a multiline field. At it the first lines
 * typed move the cursor and not the height, so a tapped line says nothing
 * about where the typing will be.
 */
export const MULTILINE_MIN_REM = 6

/** A multiline field's padding above its first line and below its last. */
const PADDING_REM = 0.75
/** One line of a multiline field, at the phone's own text size. */
const LINE_REM = 1.5
/**
 * A line as laid out, by the text's size in points and the phone's font
 * scale, which does not multiply it: Android scales large text by less.
 */
const lines = new Map<string, number>()

const OPEN = timing(220)
const CLOSE_MS = 180
/** Frames a pinned head is given to hear the last scroll of a move. */
const HEAR_FRAMES = 10
/** How often one move starts again from where Android has put the page. */
const PULLS = 3

/**
 * How long after the room's last smaller layout a pinned head still takes a
 * page pulled back for the room's doing: Fabric reports a layout before the
 * UI thread has mounted it.
 */
const SETTLE_MS = 100
/** And if no layout says the room has reached its height. */
const SETTLE_LATEST_MS = 1000
/** How long a focused field waits for a keyboard on the screen. */
const KEYBOARD_LATEST_MS = 600
/** With Reduce Motion, how long the page stays out for its move to mount. */
const SWAP_MS = 64

type Input = React.ComponentRef<typeof TextInput>
type Host = React.ComponentRef<typeof View>
type Scroller = React.ComponentRef<typeof ScrollView>

/** What the hook reads of a host node, on the phone as in the DOM. */
interface HostNode {
  parentElement: HostNode | null
  nodeName: string
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

/**
 * Tells the page of a message that must show with `field`, under it: the two
 * are brought into view now, if `field` has the focus and the keyboard is up,
 * and by every reveal of the field until the returned function is called.
 * `message` answers the message's view as it is asked: it can be drawn anew.
 */
export type ShowWith = (
  field: Input,
  message: () => Host | undefined
) => () => void

/**
 * The page's way to be told of a field's message. Only an Android page gives
 * one: elsewhere a field that has a message scrolls the page itself.
 */
export const ShowWithField = createContext<ShowWith | undefined>(undefined)

/** The room as a pinned head reads it on the UI thread. */
export interface KeyboardRoom {
  /** The height the room was last given; 0 once it has closed and settled. */
  held: SharedValue<number>
  /** The room is getting smaller, or its last smaller layout is settling. */
  shrinking: SharedValue<boolean>
  /** The height of the pills the head pins under the header. */
  pinned: SharedValue<number>
  /** As `PageKeyboardOptions`' own, for a head that watches the page's end. */
  lead: SharedValue<number | undefined>
}

export interface PageKeyboardOptions {
  /** A page that centres its content: the padding above that content. */
  centredUnder?: number
  /** Told of the room, for a head that watches the page's end. */
  keyboardRoom?: KeyboardRoom
  /**
   * Where the keyboard's rise or its closing room is taking the page next,
   * for a head pinned by a transform to go by in place of the scroll it has
   * heard of; undefined while neither moves the page.
   */
  lead?: SharedValue<number | undefined>
  /** The height of what is pinned under the header, without a `keyboardRoom`. */
  pinned?: SharedValue<number>
  /** What the tab bar covers at the page's foot, with its margin. */
  bottom?: number
  /**
   * Told of the height of the page's own content, without the room: what a
   * drag list on the page may scroll through.
   */
  contentSized?: (width: number, height: number) => void
}

export interface PageKeyboard<T> {
  /** For the scroll view: the caller's ref, held here too on Android. */
  scrollRef: React.Ref<T> | undefined
  /**
   * Puts the column in the view that hears its fields and fades it, as wide
   * as the page: on Android, else hands it back as it is.
   */
  frame: (column: React.ReactElement) => React.ReactElement
  /** The room below the column, the scroll content's last child. */
  room: React.ReactElement | null
  /**
   * For the scroll view. Off on Android, whose own scroll to a focused child
   * jumps, by where the child was before it had a place and by its edge
   * instead of the line tapped; the page reveals what takes focus itself,
   * and lets Android do it where only Android can (`follow`).
   */
  scrollsChildToFocus: boolean | undefined
  /**
   * For the scroll view, on Android: a drag is a touch wherever on the page it
   * begins, and the column hears only of those that begin in it.
   */
  handleDrag: (() => void) | undefined
  /** For the scroll view: on Android the column tells its size instead. */
  handleContentSize: PageKeyboardOptions['contentSized']
}

/** What the page and its room say to each other, one object for its life. */
interface Page {
  scroller: { current: Scroller | null }
  column: HostNode | null
  focus?: (event?: NativeSyntheticEvent<unknown>) => void
  touch?: (event: GestureResponderEvent) => void
  press?: () => void
  resize?: PageKeyboardOptions['contentSized']
  beside?: FadeWith
  showWith?: ShowWith
}

const asItIs = (column: React.ReactElement): React.ReactElement => column

const nothing = (): void => undefined

const FRAME = { alignSelf: 'stretch', alignItems: 'center' } as const

/**
 * A scrolling page's side of Android's keyboard, for `Screen` and the native
 * `StickySectionLayout`: room below the page for what the keyboard covers of
 * it, and the page's focused field, with the line under it, scrolled above
 * the keyboard.
 *
 * Android draws the app edge to edge, under the keyboard, and the window does
 * not shrink for it. iOS insets the scroll view itself
 * (`automaticallyAdjustKeyboardInsets`) and a browser has its own answer: on
 * both, this hands back what it was given and adds nothing to the page.
 *
 * Everything that changes with the keyboard lives in the room's own
 * component, so the page and its content never render for it. `fadeRef` is
 * given, on Android, the page's way to make a move of its content's own.
 */
export function usePageKeyboard<T>(
  scroller: React.Ref<T> | undefined,
  options: PageKeyboardOptions = {},
  fadeRef?: React.RefObject<FadeWith | undefined>
): PageKeyboard<T> {
  const android = Platform.OS === 'android'
  const [page] = useState<Page>(() => ({
    scroller: { current: null },
    column: null
  }))
  const animated = useAnimatedRef<Animated.ScrollView>()
  const { contentSized } = options
  page.resize = contentSized
  const sized = contentSized != null
  const opacity = useSharedValue(1)
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const hold = useCallback(
    (node: T | null) => {
      page.scroller.current = node as Scroller | null
      ;(animated as unknown as (node: T | null) => void)(node)
      if (typeof scroller === 'function') {
        const release = scroller(node)
        return typeof release !== 'function'
          ? undefined
          : () => {
              page.scroller.current = null
              release()
            }
      }
      if (scroller != null) scroller.current = node
      return undefined
    },
    [animated, page, scroller]
  )
  useImperativeHandle(
    fadeRef,
    () =>
      android
        ? move => {
            if (page.beside == null) move()
            else page.beside(move)
          }
        : undefined,
    [android, page]
  )
  const hears = useMemo(
    () => ({
      ref: (node: React.ComponentRef<typeof View> | null) => {
        page.column = node
      },
      // A text field's focus bubbles here, so no field has to report itself.
      onFocus: (event: NativeSyntheticEvent<unknown>) => page.focus?.(event),
      onTouchStart: () => page.press?.(),
      onTouchEnd: (event: GestureResponderEvent) => page.touch?.(event),
      onLayout: sized
        ? (event: LayoutChangeEvent) => {
            const { y, width, height } = event.nativeEvent.layout
            page.resize?.(width, y + height)
          }
        : undefined
    }),
    [page, sized]
  )
  const showWith = useCallback<ShowWith>(
    (field, message) => page.showWith?.(field, message) ?? nothing,
    [page]
  )
  const frame = useCallback(
    (column: React.ReactElement) => (
      <Animated.View
        testID="page-keyboard-column"
        {...hears}
        style={[FRAME, faded]}
        // Faded as one picture, which Android cuts to this view: as wide as
        // the page, for the header's glass that a pinned band draws past its
        // column. Android otherwise fades each view in it by itself, and what
        // the pinned pills cover shows through them. At full opacity it costs
        // nothing.
        needsOffscreenAlphaCompositing
      >
        <ShowWithField.Provider value={showWith}>
          {column}
        </ShowWithField.Provider>
      </Animated.View>
    ),
    [faded, hears, showWith]
  )
  if (!android)
    return {
      scrollRef: scroller,
      frame: asItIs,
      room: null,
      scrollsChildToFocus: undefined,
      handleDrag: undefined,
      handleContentSize: contentSized
    }
  return {
    scrollRef: hold,
    frame,
    scrollsChildToFocus: false,
    handleDrag: hears.onTouchStart,
    handleContentSize: undefined,
    room: (
      <PageKeyboardRoom
        page={page}
        animated={animated}
        opacity={opacity}
        centredUnder={options.centredUnder}
        keyboardRoom={options.keyboardRoom}
        lead={options.lead ?? options.keyboardRoom?.lead}
        pinned={options.pinned ?? options.keyboardRoom?.pinned}
        bottom={options.bottom}
      />
    )
  }
}

interface RoomProps extends Omit<PageKeyboardOptions, 'contentSized'> {
  page: Page
  animated: AnimatedRef<Animated.ScrollView>
  opacity: SharedValue<number>
}

/** The room itself, and the only part of a page that renders for a keyboard. */
const PageKeyboardRoom = React.memo(function PageKeyboardRoom(
  props: RoomProps
): React.ReactElement {
  const { page, animated, opacity, centredUnder, keyboardRoom, lead } = props
  const { pinned, bottom } = props
  const theme = useTheme()
  const { headerHeight } = useHeaderSlot()
  const reduced = useMotionPreference(true)
  const { fontScale } = useWindowDimensions()
  /** Which opening of the room this is, and 0 while it is closed. */
  const [opening, setOpening] = useState(0)
  const lineKey = `${theme.rem(1)} ${fontScale}`
  const [, setLine] = useState(lines.get(lineKey))
  const height = useSharedValue(0)
  const top = useSharedValue(0)
  const viewport = useSharedValue(0)
  const turn = useSharedValue(0)
  const offset = useScrollOffset(animated)
  const nudge = useSharedValue(0)
  /** Where a move is taking the page; undefined once it is there. */
  const going = useSharedValue<number | undefined>(undefined)
  // Android puts off a scrolled view's redraw to its next animation frame, and
  // a pinned head's transform is drawn in this one: the head would show a frame
  // ahead of the page. A property of the page changed with the head has both
  // drawn together. The border has no width, so nothing of it shows. A move
  // changes it itself (`ride`).
  useAnimatedReaction(
    () => offset.value,
    (now, before) => {
      if (lead == null || height.value === 0 || now === before) return
      if (going.value != null) return
      nudge.value += 1
      setNativeProps(animated, { borderTopColor: unseen(nudge.value) })
    },
    [lead]
  )
  const now: Now = {
    rem: theme.rem,
    headerHeight,
    reduced,
    centredUnder,
    keyboardRoom,
    lead,
    pinned,
    bottom,
    line: lines.get(lineKey) ?? theme.rem(LINE_REM) * Math.max(1, fontScale)
  }
  const latest = useRef(now)
  latest.current = now
  const [keys] = useState(() =>
    pageKeys({
      page,
      animated,
      nudge,
      going,
      opacity,
      height,
      top,
      viewport,
      turn,
      offset,
      latest,
      setOpening
    })
  )
  useLayoutEffect(() => keys.attach(), [keys])
  // Before the arriving page's own effects, for a page sliding out: the head
  // the two share is left as with no room, and hears no more of this one.
  useLayoutEffect(() => {
    if (keyboardRoom == null) return undefined
    return () => {
      keys.leave(keyboardRoom)
    }
  }, [keys, keyboardRoom])
  // After the commit that attached `onLayout`, so the layout the reveal waits
  // for is always reported. By the opening and not whether there is one: a room
  // that closes and opens again before a render is another.
  useLayoutEffect(() => {
    if (opening > 0) keys.opened()
  }, [keys, opening])
  // Reanimated only queues `setNativeProps`, and sends it to Android with the
  // next change of a style. So the room has one that changes with each: a
  // colour for a border it does not have. Apart from the height, which would
  // go with it each time, and a height is laid out again though it is the same.
  const style = useAnimatedStyle(() => ({ height: height.value }))
  const sent = useAnimatedStyle(() => ({ borderTopColor: unseen(nudge.value) }))
  return (
    <Animated.View
      testID="page-keyboard-room"
      style={[ROOM, style, sent]}
      onLayout={opening > 0 ? keys.laidOut : undefined}
    >
      {!lines.has(lineKey) && (
        // Two lines as a multiline field draws them, unseen: the first page
        // to need them measures them for all.
        <Text
          testID="page-keyboard-line"
          aria-hidden
          style={[SAMPLE, sampleText(theme)]}
          onLayout={event => {
            const line = event.nativeEvent.layout.height / 2
            if (line <= 0) return
            lines.set(lineKey, line)
            setLine(line)
          }}
        >
          {'0\n0'}
        </Text>
      )}
    </Animated.View>
  )
})

const ROOM = { alignSelf: 'stretch' } as const
/** A colour that shows nothing, and is not the last one. */
const unseen = (nudge: number): string => {
  'worklet'
  return `rgba(${nudge % 256}, 0, 0, 0)`
}
const SAMPLE = {
  position: 'absolute',
  opacity: 0,
  // A field's lines stand this far apart; the font's own padding is only
  // over the first and under the last.
  includeFontPadding: false
} as const
/** As `TextField`'s text. */
const sampleText = (
  theme: Theme
): { fontFamily: string; fontSize: number } => ({
  fontFamily: theme.regularTextFont,
  fontSize: theme.rem(1)
})

/** What the room's component knows as last rendered. */
interface Now extends Omit<PageKeyboardOptions, 'contentSized'> {
  rem: (size: number) => number
  headerHeight: number
  reduced: boolean
  /** The height of one line of a multiline field. */
  line: number
}

interface Parts {
  page: Page
  animated: AnimatedRef<Animated.ScrollView>
  /** Counts what is sent to the page, for the room's colour to go with it. */
  nudge: SharedValue<number>
  /** Where a move is taking the page; undefined once it is there. */
  going: SharedValue<number | undefined>
  opacity: SharedValue<number>
  height: SharedValue<number>
  /** The room's top in the scroll content, as last laid out. */
  top: SharedValue<number>
  /** The scroll view's height. */
  viewport: SharedValue<number>
  /** Counts the room's resizes: a new one ends the easing down of the last. */
  turn: SharedValue<number>
  offset: SharedValue<number>
  latest: { current: Now }
  setOpening: (opening: number) => void
}

/** Whether `input` is in the page's column, and not in a modal opened there. */
function belongsTo(input: Host | Input, column: HostNode | null): boolean {
  let node = (input as unknown as HostNode).parentElement
  while (node != null) {
    if (node === column) return true
    if (node.nodeName === 'RN:ModalHostView') return false
    node = node.parentElement
  }
  return false
}

/**
 * The scrollers of their own between `view` and the page's column, wherever
 * each is scrolled to now: the nodes with more in them than they show.
 */
function scrollersAround(
  view: Host | Input,
  column: HostNode | null
): HostNode[] {
  const found: HostNode[] = []
  if (column == null) return found
  let node = (view as unknown as HostNode).parentElement
  while (node != null && node !== column) {
    if (node.scrollHeight > node.clientHeight) found.push(node)
    node = node.parentElement
  }
  return found
}

/**
 * How the page goes there. With Reduce Motion it fades, or, where the text
 * being typed would blink, is there by a step. A step is made at once, or in
 * what is left of a move that is on its way.
 */
interface Way {
  by: 'motion' | 'fade' | 'step'
  /** The head whose card it is in, which can hold that as the page goes on. */
  head?: HeadNow
}

/** One page's keyboard: what it holds between events, and what each does. */
function pageKeys(parts: Parts): {
  attach: () => () => void
  opened: () => void
  /** The page no longer tells `room` of its own. */
  leave: (room: KeyboardRoom) => void
  laidOut: (event: LayoutChangeEvent) => void
} {
  const {
    page,
    animated,
    nudge,
    going,
    opacity,
    height,
    top,
    viewport,
    turn,
    offset,
    latest,
    setOpening
  } = parts
  const density = PixelRatio.get()
  /** Counts the moves: a new one, or a room's resize, ends the last. */
  const trip = makeMutable(0)
  /** Counts the places the page is given: no two in a row are the same. */
  const given = makeMutable(0)
  /** Counts the touches on the page, one of which can take it from a move. */
  const touches = makeMutable(0)
  let attached = false

  /** The page's field last focused, and its height as last measured. */
  let input: Input | undefined
  let tall: number | undefined
  /** Its top in the page's content, as last measured. */
  let stood: number | undefined
  /**
   * How far below the field's top the line being typed is, where it was last
   * tapped; undefined while the field holds its foot.
   */
  let line: number | undefined
  /** The last tap in a field, until a focus takes it or the keyboard goes. */
  let tap: { field: unknown; y: number } | undefined

  /** What was last looked at since a focus, and the scrollers around it. */
  let around: { view: Host | Input; scrollers: HostNode[] } | undefined

  /** The message that must show with a field, while it has one. */
  let below: { field: Input; message: Parameters<ShowWith>[1] } | undefined

  let open = false
  let openings = 0
  /** The height the room is going to, and the last laid out. */
  let want = 0
  let laid = 0
  /** The room has been laid out at `want`. */
  let steady = true
  /** On a centred page, how much of the room moves the content. */
  let moving = 0
  /** The field is to be revealed once the room is laid out. */
  let pending = false
  /** The room was last made smaller, and has not been laid out so yet. */
  let lowered = false
  /** A field just focused is to be revealed with no keyboard, if none comes. */
  let bare: ReturnType<typeof setTimeout> | undefined
  /** Whether Android scrolls the page to a focus or a cursor itself. */
  let following = false
  let settling: ReturnType<typeof setTimeout> | undefined
  let arriving: ReturnType<typeof setTimeout> | undefined

  /** With Reduce Motion, the cross-fade that stands in for motion. */
  const { fade, beside, flush, stay, start, stop } = pageFade(
    page,
    opacity,
    () => (pending ? ARRIVE_LATEST_MS : SWAP_MS)
  )

  const held = (): Input | undefined =>
    attached && input?.isFocused() === true ? input : undefined

  // --- The room ---------------------------------------------------------

  const place = (to: number): void => {
    'worklet'
    height.value = to
  }
  /** A resize that moves what shows, with Reduce Motion on. */
  const swap = (): void => {
    fade(() => {
      scheduleOnUI(place, want)
    })
  }
  /**
   * Eases the room down to `to`, and Android puts the page back at its new end
   * as it lays each height out. A pinned head goes by the scrolls it hears of,
   * and would hear of that one a frame late, so it is told the place as `lead`
   * with the height: one commit then mounts the room, the page's place and the
   * head's. A `scrollTo` here would move the page on a frame of its own.
   */
  const lower = (
    to: number,
    lead: SharedValue<number | undefined> | undefined
  ): void => {
    'worklet'
    const from = height.value
    const mine = turn.value
    let start: number | undefined
    let heard = 0
    // Plain: the worklet's own, and it asks for itself again.
    const step = (now: number): void => {
      if (turn.value !== mine) return
      start ??= now
      const done = Math.min(1, (now - start) / CLOSE_MS)
      const eased = done < 1 ? from + (to - from) * EASE_OUT(done) : to
      // In whole pixels, as Android lays the room out: else the head, told a
      // place between two, stands up to a pixel off the page.
      const next = Math.round(eased * density) / density
      const end = Math.max(0, top.value + next - viewport.value)
      const past = offset.value - end
      height.value = next
      if (lead != null && going.value == null)
        lead.value = past > 0 ? end : undefined
      // The head goes by the page's scrolls again once it has heard the last,
      // to the pixel: let go sooner, it would stand off the page by the rest.
      if (done < 1 || (past * density > 0.5 && ++heard < HEAR_FRAMES))
        requestAnimationFrame(step)
      else if (lead != null && going.value == null) lead.value = undefined
    }
    requestAnimationFrame(step)
  }
  /**
   * The field is looked at again: a shorter keyboard ended a move on its way,
   * or the field has a message to show with it (`showWith`).
   */
  const resume = (): void => {
    if (held() == null || want === 0) return
    pending = true
    if (steady) arrive()
  }
  /**
   * Takes the room to `to`. Only the part of it in view, or that holds a
   * centred card up (`free`), moves anything that shows, so only that part
   * takes time. All in one frame, from the live scroll offset: a closing
   * usually starts with a drag, the page still moving.
   */
  const resize = (
    to: number,
    free: number,
    reduce: boolean,
    room: KeyboardRoom | undefined,
    lead: SharedValue<number | undefined> | undefined
  ): void => {
    'worklet'
    turn.value += 1
    trip.value += 1
    const moved = going.value != null
    going.value = undefined
    if (lead != null) lead.value = undefined
    const from = height.value
    if (to >= from) {
      if (room != null) {
        room.held.value = to
        room.shrinking.value = false
      }
      const shows = Math.min(to, free)
      if (from >= shows) height.value = to
      else if (reduce) scheduleOnRN(swap)
      else
        height.value = withTiming(shows, OPEN, finished => {
          if (finished === true) height.value = to
        })
      return
    }
    // Before the height drops, so no scroll of the page's is misread.
    if (room != null) room.shrinking.value = true
    const inView = offset.value + viewport.value - top.value
    const cut = Math.min(from, Math.max(to, free, inView))
    height.value = cut
    if (moved && to > 0) scheduleOnRN(resume)
    if (cut <= to) return
    if (reduce) scheduleOnRN(swap)
    else lower(to, lead)
  }

  const close = (): void => {
    open = false
    laid = 0
    steady = true
    setOpening(0)
  }
  /** The pinned head watches the page's end again, `ms` from now. */
  const settle = (ms: number): void => {
    clearTimeout(settling)
    settling = setTimeout(() => {
      const room = latest.current.keyboardRoom
      if (room != null) {
        room.shrinking.value = false
        room.held.value = want
      }
      if (want === 0 && open) close()
    }, ms)
  }

  /** The field just focused waits for no keyboard any more. */
  const drop = (): void => {
    clearTimeout(bare)
    bare = undefined
  }

  const arrive = (): void => {
    clearTimeout(arriving)
    if (!pending) return
    pending = false
    reveal()
  }

  const apply = (): void => {
    const there = Math.abs(laid - want) <= 1
    if (steady && there) {
      arrive()
      return
    }
    // Back at the height last laid out, before another was: no layout comes.
    steady = there
    if (lowered) settle(SETTLE_LATEST_MS)
    else clearTimeout(settling)
    clearTimeout(arriving)
    const { reduced, keyboardRoom, lead } = latest.current
    scheduleOnUI(resize, want, moving, reduced, keyboardRoom, lead)
    if (there) arrive()
    else if (pending)
      arriving = setTimeout(() => {
        // Taken as laid out, or every later focus would wait as long.
        laid = want
        steady = true
        arrive()
      }, ARRIVE_LATEST_MS)
  }

  /**
   * Measures what the keyboard covers of the page, and makes the room that.
   * The field is revealed for a new focus or a keyboard no shorter.
   */
  const cover = (): void => {
    page.scroller.current?.measureInWindow((_x, y, _width, tallness) => {
      const screenY = Keyboard.metrics()?.screenY
      if (held() == null || screenY == null) return
      const over = y + tallness - screenY
      // A floating or a hardware keyboard covers nothing.
      const covered = over < 1 ? 0 : over
      const focused = bare != null
      drop()
      if (covered === 0 && focused) alone()
      viewport.value = tallness
      const go = (free: number): void => {
        const shorter = covered < want - 1
        if (covered === 0) pending = false
        else if (focused || !shorter) pending = true
        if (shorter) lowered = true
        else if (covered > want + 1) lowered = false
        moving = free
        want = covered
        if (open) {
          apply()
        } else if (covered > 0) {
          open = true
          setOpening(++openings)
        }
      }
      const { centredUnder } = latest.current
      if (centredUnder == null || page.column == null) go(0)
      else
        (
          page.column as unknown as React.ComponentRef<typeof View>
        ).measureInWindow((_left, _top, _wide, content) => {
          go(Math.max(0, tallness - centredUnder - content))
        })
    })
  }

  // --- The field --------------------------------------------------------

  /** Takes the field's height, which a short field's tapped line goes by. */
  const size = (now: number): void => {
    tall = now
    if (now <= latest.current.rem(MULTILINE_MIN_REM) + 1) line = undefined
  }

  /**
   * Takes the page to `to` on the UI thread, in motion or at once. The place
   * goes to Android as the page's `contentOffset` with the head's own in the
   * same commit: a scroll command would move the page on a frame of its own,
   * and the head, told of it by the scroll's event, a frame after.
   */
  const ride = (
    goal: number,
    atOnce: boolean,
    lead: SharedValue<number | undefined> | undefined
  ): void => {
    'worklet'
    trip.value += 1
    const mine = trip.value
    going.value = goal
    const before = touches.value
    let from = offset.value
    // Every place this has put the page. Heard anywhere else, a finger has
    // it, or Android has put it where a cursor is (`follow`), or at the end of
    // a page that got shorter: the move goes on from there.
    let places = [from]
    let pulls = 0
    let start: number | undefined
    let heard = 0
    const step = (now: number): void => {
      // Read each time: a step can take it on (`seek`).
      const to = going.value
      if (trip.value !== mine || to == null) return
      const at = offset.value
      const astray = !places.some(place => Math.abs(place - at) * density < 2)
      // The touch may be told of only after what it did to the page.
      const taken = touches.value !== before && (astray || pulls > 0)
      if (astray && !taken && pulls < PULLS) {
        pulls++
        from = at
        places = [from]
        start = undefined
      }
      if (start == null) {
        start = now
        // Android eases a page to its cursor, and would put it back at every
        // frame until it is done. Only a scroll command ends that.
        scrollTo(animated, 0, at, false)
      }
      const done = atOnce ? 1 : Math.min(1, (now - start) / OPEN.duration)
      const eased = done < 1 ? from + (to - from) * EASE_OUT(done) : to
      const pixel = Math.round(eased * density)
      const next = pixel / density
      if (!taken && next !== places[places.length - 1]) {
        places.push(next)
        heard = 0
        nudge.value += 1
        given.value += 1
        setNativeProps(animated, {
          contentOffset: {
            // Android passes over a place it was last given, wherever the
            // page has gone since, so no two in a row are the same, by a count
            // that nothing else moves on; and it cuts a part of a pixel off.
            x: (given.value % 64) / 512,
            y: (pixel + 0.25) / density
          },
          // As the reaction to the page's scrolls: drawn in this frame.
          borderTopColor: unseen(nudge.value)
        })
        if (lead != null) lead.value = next
      }
      if (
        !taken &&
        (done < 1 ||
          (Math.abs(offset.value - next) * density > 0.5 &&
            ++heard < HEAR_FRAMES))
      ) {
        requestAnimationFrame(step)
        return
      }
      going.value = undefined
      if (lead != null) lead.value = undefined
    }
    requestAnimationFrame(step)
  }
  /**
   * Moves the page if what must show does not, judged where the page is, or
   * is going, as this runs. A fade is asked of `out`, which looks again.
   */
  const seek = (
    aim: Aim & Way,
    lead: SharedValue<number | undefined> | undefined,
    out: () => void
  ): void => {
    'worklet'
    // As drawn: a move, or the closing room, has sent the page on before the
    // head or `offset` hears of it.
    const head =
      aim.head == null
        ? undefined
        : leading(
            { y: aim.head.y.value, collapse: aim.head.collapse.value },
            lead?.value
          )
    const here = going.value ?? lead?.value ?? offset.value
    // With the page there, a head draws its card as a page at `at` would.
    const at = head == null ? here : headAt(head, here).collapse
    const place = placeFor(aim, at)
    if (place == null) return
    // The card goes up only as the page goes on from where it is now, and
    // back down only with a page above where the head has it.
    const to =
      head == null || place <= head.collapse
        ? place
        : Math.min(aim.end, head.y + place - head.collapse)
    if (aim.by === 'fade') scheduleOnRN(out)
    // What is above the field grows frame by frame, and a new move for each
    // would never get under way.
    else if (aim.by === 'step' && going.value != null) going.value = to
    else ride(to, aim.by === 'step', lead)
  }

  /**
   * How far the scrollers around `view` have scrolled. They are found once
   * for a focus: a look at each frame reads only those, and most have none.
   */
  const scrolledAround = (view: Host | Input): number => {
    if (around?.view !== view)
      around = { view, scrollers: scrollersAround(view, page.column) }
    return around.scrollers.reduce((sum, node) => sum + node.scrollTop, 0)
  }

  /**
   * `view`'s place in the page, how far its message hangs below it, and what
   * shows of the page, then `seek`. A move that fades is made by `again`, once
   * the page is out: by then the view may stand elsewhere, or the keyboard may
   * have gone.
   */
  const look = (
    view: Host | Input,
    aimed: (
      tall: number,
      hangs: number
    ) => Omit<Aim, 'y' | 'pageTop' | 'end'> & Way,
    still: () => boolean,
    again: () => void
  ): void => {
    const scroller = page.scroller.current
    const inner = scroller?.getInnerViewRef()
    if (scroller == null || inner == null) return
    const out = (): void => {
      fade(again)
    }
    scroller.measureInWindow((_x, pageTop, _wide, tallness) => {
      inner.measureInWindow((_left, _top, _width, content) => {
        view.measureLayout(inner, (_atX, y, _across, tall) => {
          const go = (hangs: number): void => {
            if (!attached || !still()) return
            if (view === input) stood = y
            const aim = aimed(tall, hangs)
            // A layout's place leaves out what a scroller has scrolled.
            const past = scrolledAround(view)
            scheduleOnUI(
              seek,
              {
                ...aim,
                y: y - past,
                was: aim.was == null ? undefined : aim.was - past,
                pageTop,
                limit: Math.min(aim.limit, pageTop + tallness),
                end: Math.max(0, content - tallness)
              },
              latest.current.lead,
              out
            )
          }
          const message = below?.field === view ? below.message() : undefined
          if (message == null) go(0)
          else
            message.measureLayout(inner, (_atLeft, at, _over, high) => {
              go(at + high - y - tall)
            })
        })
      })
    })
  }

  /** The window's place the page's content shows from. */
  const under = (): number => {
    const { headerHeight, pinned } = latest.current
    return headerHeight + (pinned?.value ?? 0)
  }
  /** What of the held field, `whole` tall, must show between two places. */
  const part = (
    whole: number,
    space: number,
    change?: number
  ): { top: number; foot: number } => {
    const { rem, line: tallLine } = latest.current
    return partOf({
      whole,
      space,
      line,
      tallLine,
      padding: rem(PADDING_REM),
      moved: change != null
    })
  }

  /**
   * Scrolls the page so the field, or in one too tall for the space the line
   * being typed, stands clear of the keyboard and of the header, its message
   * with it. `change` is the field's own change of height, and `was` where it
   * stood before what is above it moved it. The page is `out` for the move, or
   * it is still to fade.
   */
  function reveal(change?: number, was?: number, out = false): void {
    flush()
    const field = held()
    const limit = Keyboard.metrics()?.screenY
    if (field != null && limit != null) {
      const room = latest.current.rem(FIELD_ROOM_REM)
      look(
        field,
        (whole, hangs) => {
          // The field's room holds a line of a message, and no more.
          const gap = Math.max(room, hangs + KEYBOARD_GAP)
          return {
            ...part(whole, limit - under() - gap, change),
            gap,
            under: under(),
            limit,
            nearest: false,
            was,
            // A field that is moved keeps its place on the screen, so the page
            // goes with it. One that grows by a line keeps its foot in place:
            // a fade would blink the text being typed.
            by:
              was != null || out
                ? 'step'
                : !latest.current.reduced
                  ? 'motion'
                  : change != null && change > 0
                    ? 'step'
                    : 'fade'
          }
        },
        () => held() === field,
        () => {
          reveal(change, undefined, true)
        }
      )
      followHeld()
    }
    stay()
  }

  /** Reveals what took focus and has no keyboard of its own: a button too. */
  const show = (
    view: Host | Input,
    still: () => boolean,
    out = false
  ): void => {
    const { bottom = 0, headerHeight, reduced } = latest.current
    const mine = view === input
    // A button can stand in what is pinned itself.
    const over = mine ? under() : headerHeight
    // Scrolled past, a pinned band is drawn under the header, though its place
    // in the page is above it: nothing in one is ever to be brought down.
    const { parentElement } = view as unknown as HostNode
    const pinned = inPinnedBand(parentElement)
    // Held in sight, a card is not where its place in the page says it is.
    const head = headAround(parentElement)
    page.scroller.current?.measureInWindow((_x, y, _wide, tallness) => {
      // Here and not before: the content measures for its own move first.
      flush()
      // A key can take the focus from a field with its keyboard still up.
      const keyboard = Keyboard.metrics()?.screenY ?? Infinity
      const limit = Math.min(y + tallness - bottom, keyboard)
      // Judged by where the page is going (`seek`): another control focused a
      // moment ago may have it on its way.
      look(
        view,
        whole => {
          const space = limit - over
          return {
            ...(whole <= space || (mine && line != null)
              ? part(whole, space)
              : { top: 0, foot: Math.min(whole, latest.current.line) }),
            gap: 0,
            under: pinned ? -Infinity : over,
            limit,
            nearest: true,
            head,
            by: out ? 'step' : reduced ? 'fade' : 'motion'
          }
        },
        still,
        () => {
          show(view, still, true)
        }
      )
    })
  }
  /** No keyboard came for the field: a hardware one types in it. */
  function alone(): void {
    drop()
    const field = held()
    if (field == null) return
    show(field, () => held() === field)
    follow(true)
  }

  /**
   * Has Android scroll the page to a focus or a cursor itself, as it does for
   * a scroll view that says nothing: for a hardware keyboard, whose cursor
   * and next focus only Android follows, and for a keyboard's own arrows in a
   * field too tall for the space. Any touch ends it. For a focus, a touch or a
   * keyboard only, never as the page mounts: the scroller's ref then still
   * holds nothing, and telling it throws on Android.
   */
  function follow(on: boolean): void {
    if (on === following) return
    following = on
    scheduleOnUI(() => {
      'worklet'
      nudge.value += 1
      setNativeProps(animated, { scrollsChildToFocus: on })
    })
  }

  /**
   * Whether Android follows the held field's cursor. It does while the
   * keyboard covers nothing: a hardware one may be typing. Under one that
   * covers the page it does only in a field too tall for the space, where
   * Android alone knows the line the keyboard's arrows go to; in a field that
   * fits, its own scroll would be against this page's.
   */
  function followHeld(): void {
    const limit = Keyboard.metrics()?.screenY
    const room = latest.current.rem(FIELD_ROOM_REM)
    follow(want === 0 || limit == null || (tall ?? 0) + room > limit - under())
  }

  /** The room has a new place: the field may have a new height, or place. */
  const grown = (): void => {
    const field = held()
    const inner = page.scroller.current?.getInnerViewRef()
    if (field == null || inner == null) return
    field.measureLayout(inner, (_x, y, _width, now) => {
      if (held() !== field) return
      const was = stood
      const change = now - (tall ?? now)
      if (tall != null && Math.abs(change) < 0.5) {
        // Less than that is kept for the next, or it would add up unseen.
        if (was != null && Math.abs(y - was) < 0.5) return
        stood = y
        if (was != null) reveal(undefined, was)
        return
      }
      stood = y
      // A line added or removed at the cursor moves the cursor with it, and
      // never out of the field.
      if (line != null)
        line = Math.max(Math.min(line, latest.current.line), line + change)
      size(now)
      if (change !== 0) reveal(change)
    })
  }

  const focus = (event?: NativeSyntheticEvent<unknown>): void => {
    around = undefined
    const field = TextInput.State.currentlyFocusedInput() as Input | null
    const target = event?.target as unknown as Partial<Host> | undefined
    if (field == null) {
      // A button or a card: Android gives one focus only for a key.
      if (
        typeof target?.measureLayout !== 'function' ||
        !belongsTo(target as Host, page.column)
      )
        return
      show(target as Host, () => true)
      follow(true)
      return
    }
    if (!belongsTo(field, page.column)) return
    drop()
    input = field
    tall = undefined
    stood = undefined
    line = tap?.field === field ? tap.y : undefined
    tap = undefined
    field.measureInWindow((_x, _y, _width, now) => {
      if (input !== field) return
      size(now)
      drop()
      bare = setTimeout(alone, KEYBOARD_LATEST_MS)
      // No keyboardDidShow follows a focus with the keyboard already up.
      if (Keyboard.isVisible()) cover()
    })
  }

  const showWith: ShowWith = (field, message) => {
    const mine = { field, message }
    below = mine
    // One just focused is still to be measured, or waits for its keyboard:
    // the reveal that follows takes the message with it.
    if (held() === field && tall != null && bare == null) resume()
    return () => {
      if (below === mine) below = undefined
    }
  }

  const press = (): void => {
    follow(false)
    scheduleOnUI(() => {
      'worklet'
      touches.value += 1
    })
  }

  /** Where a field was tapped. A touch that became a scroll never ends. */
  const touch = (event: GestureResponderEvent): void => {
    const field = event.target as unknown as Partial<Input> | null
    if (typeof field?.isFocused !== 'function') return
    const y = event.nativeEvent.locationY
    // Kept for a field that reads as focused too: a press focuses its field
    // as the touch ends, before the focus itself is told.
    tap = { field, y }
    if (field !== held()) return
    if ((tall ?? 0) > latest.current.rem(MULTILINE_MIN_REM) + 1) line = y
    // The press ended it, and no focus follows a tap in the field in focus.
    followHeld()
  }

  const hide = (): void => {
    pending = false
    tap = undefined
    clearTimeout(arriving)
    drop()
    // Still in the field with the keyboard put away: a hardware one may type.
    follow(held() != null)
    want = 0
    if (!open) return
    lowered = true
    apply()
  }

  return {
    attach: () => {
      attached = true
      start()
      page.focus = focus
      page.touch = touch
      page.press = press
      page.beside = beside
      page.showWith = showWith
      const shown = Keyboard.addListener('keyboardDidShow', () => {
        if (held() != null) cover()
      })
      const hidden = Keyboard.addListener('keyboardDidHide', hide)
      return () => {
        attached = false
        page.focus = undefined
        page.touch = undefined
        page.press = undefined
        page.beside = undefined
        page.showWith = undefined
        shown.remove()
        hidden.remove()
        turn.value += 1
        trip.value += 1
        drop()
        clearTimeout(settling)
        clearTimeout(arriving)
        stop()
      }
    },
    opened: () => {
      if (want === 0) close()
      else apply()
    },
    leave: room => {
      // A resize begun for that head goes on without it.
      if (attached && open) {
        const { reduced, keyboardRoom, lead } = latest.current
        scheduleOnUI(resize, want, moving, reduced, keyboardRoom, lead)
      }
      scheduleOnUI(() => {
        'worklet'
        // A move ends here: it would go on telling that head of its places.
        trip.value += 1
        going.value = undefined
        room.held.value = 0
        room.shrinking.value = false
        room.lead.value = undefined
      })
    },
    laidOut: event => {
      const { y, height: tallness } = event.nativeEvent.layout
      laid = tallness
      top.value = y
      // Android lays out in whole pixels, so the two are seldom equal.
      if (Math.abs(laid - want) > 1) {
        // One was on its way after all, and the last is still to come.
        if (steady && want > 0) pending = true
        steady = false
        return
      }
      steady = true
      if (lowered) {
        lowered = false
        settle(SETTLE_MS)
      }
      if (want === 0) close()
      else if (pending) arrive()
      else grown()
    }
  }
}
