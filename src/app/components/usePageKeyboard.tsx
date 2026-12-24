import React, {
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
  PixelRatio,
  Platform,
  type ScrollView,
  TextInput,
  type View
} from 'react-native'
import Animated, {
  type AnimatedRef,
  ReduceMotion,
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

import { useTheme } from '../theme/ThemeContext'
import { useHeaderSlot } from './headerSlot'
import { holdHeaderGlass } from './pinnedGlass'
import { EASE_OUT, FADE_IN_MS, FADE_OUT_MS } from './presenceMotion'
import {
  revealAboveKeyboard,
  scrollPageToKeyboard
} from './revealAboveKeyboard'
import { useMotionPreference } from './useMotionPreference'

/**
 * The space a page keeps under its focused field, which holds the message
 * line a field shows below itself.
 */
export const FIELD_ROOM_REM = 3

/**
 * A field no taller than this holds its foot, whatever was tapped in it:
 * `TextField`'s minimum height for a multiline field. At it the first lines
 * typed move the cursor and not the height, so a tapped line says nothing
 * about where the typing will be.
 */
export const MULTILINE_MIN_REM = 6

/** One line of a multiline field, and the field's padding below its last. */
const LINE_REM = 1.5
const PADDING_REM = 0.75

// The motion picks itself from the viewer's setting (`useMotionPreference`),
// so Reanimated's own reading of it must not skip the motion as well.
const timing = (
  duration: number
): {
  duration: number
  easing: typeof EASE_OUT
  reduceMotion: ReduceMotion
} => ({
  duration,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
})
const OPEN = timing(220)
const CLOSE_MS = 180
/** Frames a pinned head is given to hear the closing room's last scroll. */
const HEAR_FRAMES = 10
const LEAVE = timing(FADE_OUT_MS)
const RETURN = timing(FADE_IN_MS)

/**
 * How long after the room's last smaller layout a pinned head still takes a
 * page pulled back for the room's doing: Fabric reports a layout before the
 * UI thread has mounted it.
 */
const SETTLE_MS = 100
/** And if no layout says the room has reached its height. */
const SETTLE_LATEST_MS = 1000
/** How long a reveal waits for a layout that never comes. */
const ARRIVE_LATEST_MS = 600
/** With Reduce Motion, how long the page stays out for its move to mount. */
const SWAP_MS = 64

type Input = React.ComponentRef<typeof TextInput>
type Scroller = React.ComponentRef<typeof ScrollView>

/** What the hook reads of a host node, on the phone as in the DOM. */
interface HostNode {
  parentElement: HostNode | null
  nodeName: string
}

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
   * Where a closing room is taking the page next, for a head pinned by a
   * transform to go by in place of the scroll it has heard of; undefined
   * while no room moves the page.
   */
  lead?: SharedValue<number | undefined>
}

/**
 * With Reduce Motion: makes `move` while the page is faded out, in the one
 * fade that reveals the field just focused, or in one of its own when no
 * reveal comes.
 */
export type FadeWith = (move: () => void) => void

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
}

/** What the page and its room say to each other, one object for its life. */
interface Page {
  scroller: { current: Scroller | null }
  column: HostNode | null
  focus?: () => void
  touch?: (event: GestureResponderEvent) => void
  beside?: FadeWith
}

const asItIs = (column: React.ReactElement): React.ReactElement => column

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
      onFocus: () => page.focus?.(),
      onTouchEnd: (event: GestureResponderEvent) => page.touch?.(event)
    }),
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
        {column}
      </Animated.View>
    ),
    [faded, hears]
  )
  if (!android) return { scrollRef: scroller, frame: asItIs, room: null }
  return {
    scrollRef: hold,
    frame,
    room: (
      <PageKeyboardRoom
        page={page}
        animated={animated}
        opacity={opacity}
        centredUnder={options.centredUnder}
        keyboardRoom={options.keyboardRoom}
        lead={options.lead ?? options.keyboardRoom?.lead}
      />
    )
  }
}

interface RoomProps extends PageKeyboardOptions {
  page: Page
  animated: AnimatedRef<Animated.ScrollView>
  opacity: SharedValue<number>
}

/** The room itself, and the only part of a page that renders for a keyboard. */
const PageKeyboardRoom = React.memo(function PageKeyboardRoom(
  props: RoomProps
): React.ReactElement {
  const { page, animated, opacity, centredUnder, keyboardRoom, lead } = props
  const theme = useTheme()
  const { headerHeight } = useHeaderSlot()
  const reduced = useMotionPreference(true)
  const [open, setOpen] = useState(false)
  const height = useSharedValue(0)
  const top = useSharedValue(0)
  const viewport = useSharedValue(0)
  const turn = useSharedValue(0)
  const offset = useScrollOffset(animated)
  const flip = useSharedValue(false)
  // Android puts off a scrolled view's redraw to its next animation frame, and
  // a pinned head's transform is drawn in this one: the head would show a frame
  // ahead of the page. A property of the page changed with the head has both
  // drawn together. The border has no width, so nothing of it shows.
  useAnimatedReaction(
    () => offset.value,
    (now, before) => {
      if (lead == null || height.value === 0 || now === before) return
      flip.value = !flip.value
      setNativeProps(animated, {
        borderTopColor: flip.value ? 'rgba(0, 0, 0, 0)' : 'rgba(1, 1, 1, 0)'
      })
    },
    [lead]
  )
  const now: Now = {
    rem: theme.rem,
    headerHeight,
    reduced,
    centredUnder,
    keyboardRoom,
    lead
  }
  const latest = useRef(now)
  latest.current = now
  const [keys] = useState(() =>
    pageKeys({
      page,
      opacity,
      height,
      top,
      viewport,
      turn,
      offset,
      latest,
      setOpen
    })
  )
  useLayoutEffect(() => keys.attach(), [keys])
  // After the commit that attached `onLayout`, so the layout the reveal waits
  // for is always reported.
  useLayoutEffect(() => {
    if (open) keys.opened()
  }, [keys, open])
  const style = useAnimatedStyle(() => ({ height: height.value }))
  return (
    <Animated.View
      testID="page-keyboard-room"
      style={[ROOM, style]}
      onLayout={open ? keys.laidOut : undefined}
    />
  )
})

const ROOM = { alignSelf: 'stretch' } as const

/** What the room's component knows as last rendered. */
interface Now extends PageKeyboardOptions {
  rem: (size: number) => number
  headerHeight: number
  reduced: boolean
}

interface Parts {
  page: Page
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
  setOpen: (open: boolean) => void
}

/** Whether `input` is in the page's column, and not in a modal opened there. */
function belongsTo(input: Input, column: HostNode | null): boolean {
  let node = (input as unknown as HostNode).parentElement
  while (node != null) {
    if (node === column) return true
    if (node.nodeName === 'RN:ModalHostView') return false
    node = node.parentElement
  }
  return false
}

/** One page's keyboard: what it holds between events, and what each does. */
function pageKeys(parts: Parts): {
  attach: () => () => void
  opened: () => void
  laidOut: (event: LayoutChangeEvent) => void
} {
  const {
    page,
    opacity,
    height,
    top,
    viewport,
    turn,
    offset,
    latest,
    setOpen
  } = parts
  const density = PixelRatio.get()
  let attached = false

  /** The page's field last focused, and its height as last measured. */
  let input: Input | undefined
  let tall: number | undefined
  /**
   * How far below the field's top the line being typed is, where it was last
   * tapped; undefined while the field holds its foot.
   */
  let line: number | undefined
  /** The last tap in a field, until a focus takes it or the keyboard goes. */
  let tap: { field: unknown; y: number } | undefined

  let open = false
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
  let settling: ReturnType<typeof setTimeout> | undefined
  let arriving: ReturnType<typeof setTimeout> | undefined

  /** With Reduce Motion: the column is there, going, or out. */
  let column: 'in' | 'leaving' | 'out' = 'in'
  let moves: Array<() => void> = []
  let frame: number | undefined
  let returning: ReturnType<typeof setTimeout> | undefined
  /** A move of the content's own that waits for the next reveal. */
  let besides: (() => void) | undefined
  let waiting: ReturnType<typeof setTimeout> | undefined

  const held = (): Input | undefined =>
    attached && input?.isFocused() === true ? input : undefined

  // --- The cross-fade that stands in for motion -------------------------

  const back = (): void => {
    if (column === 'in') holdHeaderGlass(page, false)
  }
  const comeBack = (): void => {
    clearTimeout(returning)
    returning = setTimeout(
      () => {
        column = 'in'
        scheduleOnUI(() => {
          'worklet'
          opacity.value = withTiming(1, RETURN, finished => {
            if (finished === true) scheduleOnRN(back)
          })
        })
      },
      pending ? ARRIVE_LATEST_MS : SWAP_MS
    )
  }
  const gone = (): void => {
    if (!attached) return
    column = 'out'
    const due = moves
    moves = []
    for (const move of due) move()
    comeBack()
  }
  /** Makes `move` while the column is out: at once, or once it has faded. */
  const fade = (move: () => void): void => {
    if (column === 'out') {
      move()
      comeBack()
      return
    }
    moves.push(move)
    if (column === 'leaving') return
    column = 'leaving'
    // The column's panes may be drawing the header's glass: the header draws
    // its own first, and the fade starts on the frame after it has.
    holdHeaderGlass(page, true)
    frame = requestAnimationFrame(() => {
      scheduleOnUI(() => {
        'worklet'
        opacity.value = withTiming(0, LEAVE, finished => {
          if (finished === true) scheduleOnRN(gone)
        })
      })
    })
  }

  const besidesNow = (): void => {
    clearTimeout(waiting)
    const move = besides
    besides = undefined
    if (move != null) fade(move)
  }
  /** One fade for both, not a jump or a blink before the keyboard's own. */
  const beside: FadeWith = move => {
    besides = move
    clearTimeout(waiting)
    waiting = setTimeout(besidesNow, ARRIVE_LATEST_MS)
  }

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
      if (lead != null) lead.value = past > 0 ? end : undefined
      // The head goes by the page's scrolls again once it has heard the last,
      // to the pixel: let go sooner, it would stand off the page by the rest.
      if (done < 1 || (past * density > 0.5 && ++heard < HEAR_FRAMES))
        requestAnimationFrame(step)
      else if (lead != null) lead.value = undefined
    }
    requestAnimationFrame(step)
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
    if (cut <= to) return
    if (reduce) scheduleOnRN(swap)
    else lower(to, lead)
  }

  const close = (): void => {
    open = false
    laid = 0
    steady = true
    setOpen(false)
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

  const arrive = (): void => {
    clearTimeout(arriving)
    if (!pending) return
    pending = false
    reveal()
  }

  const apply = (): void => {
    if (steady && Math.abs(laid - want) <= 1) {
      arrive()
      return
    }
    steady = false
    if (lowered) settle(SETTLE_LATEST_MS)
    else clearTimeout(settling)
    clearTimeout(arriving)
    if (pending) arriving = setTimeout(arrive, ARRIVE_LATEST_MS)
    const { reduced, keyboardRoom, lead } = latest.current
    scheduleOnUI(resize, want, moving, reduced, keyboardRoom, lead)
  }

  /**
   * Measures what the keyboard covers of the page, and makes the room that.
   * The field is revealed for a new focus or a keyboard no shorter.
   */
  const cover = (focused: boolean): void => {
    page.scroller.current?.measureInWindow((_x, y, _width, tallness) => {
      const screenY = Keyboard.metrics()?.screenY
      if (held() == null || screenY == null) return
      const over = y + tallness - screenY
      // A floating or a hardware keyboard covers nothing.
      const covered = over < 1 ? 0 : over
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
          setOpen(true)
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
   * Scrolls the page so the field, or in one too tall for the space the line
   * being typed, stands clear of the keyboard; `change` is the field's own
   * change of height, after which what must show may also have gone up behind
   * the header.
   */
  function reveal(change?: number): void {
    besidesNow()
    const field = held()
    const keyboardTop = Keyboard.metrics()?.screenY
    if (field != null && keyboardTop != null) {
      const { rem, headerHeight, keyboardRoom, reduced } = latest.current
      const gap = rem(FIELD_ROOM_REM)
      const under = headerHeight + (keyboardRoom?.pinned.value ?? 0)
      const whole = tall ?? 0
      const fits = whole + gap <= keyboardTop - under
      const foot =
        fits || line == null ? undefined : Math.min(whole, line + rem(LINE_REM))
      const top = fits
        ? 0
        : Math.max(
            0,
            line == null
              ? whole - rem(LINE_REM + PADDING_REM)
              : line - rem(LINE_REM)
          )
      revealAboveKeyboard(
        field,
        (target, space) => {
          const scroll = (): void => {
            scrollPageToKeyboard(page.scroller)(target, space)
          }
          // A field growing by a line keeps its foot in place on the screen:
          // a fade would blink the text being typed.
          if (reduced && !(change != null && change > 0)) fade(scroll)
          else scroll()
        },
        change == null ? { gap, foot } : { gap, foot, top, under }
      )
    }
    if (column === 'out') comeBack()
  }

  /** The room has a new place: the field may have changed its height. */
  const grown = (): void => {
    const field = held()
    field?.measureInWindow((_x, _y, _width, now) => {
      if (held() !== field) return
      const change = now - (tall ?? now)
      if (tall != null && Math.abs(change) < 0.5) return
      // A line added or removed at the cursor moves the cursor with it, and
      // never out of the field.
      if (line != null)
        line = Math.max(
          Math.min(line, latest.current.rem(LINE_REM)),
          line + change
        )
      size(now)
      if (change !== 0) reveal(change)
    })
  }

  const focus = (): void => {
    const field = TextInput.State.currentlyFocusedInput() as Input | null
    if (field == null || !belongsTo(field, page.column)) return
    input = field
    tall = undefined
    line = tap?.field === field ? tap.y : undefined
    tap = undefined
    field.measureInWindow((_x, _y, _width, now) => {
      if (input !== field) return
      size(now)
      // No keyboardDidShow follows a focus with the keyboard already up.
      if (Keyboard.isVisible()) cover(true)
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
    if (
      field === held() &&
      (tall ?? 0) > latest.current.rem(MULTILINE_MIN_REM) + 1
    )
      line = y
  }

  const hide = (): void => {
    pending = false
    tap = undefined
    clearTimeout(arriving)
    want = 0
    if (!open) return
    lowered = true
    apply()
  }

  return {
    attach: () => {
      attached = true
      page.focus = focus
      page.touch = touch
      page.beside = beside
      const shown = Keyboard.addListener('keyboardDidShow', () => {
        if (held() != null) cover(false)
      })
      const hidden = Keyboard.addListener('keyboardDidHide', hide)
      return () => {
        attached = false
        page.focus = undefined
        page.touch = undefined
        page.beside = undefined
        besides = undefined
        shown.remove()
        hidden.remove()
        turn.value += 1
        clearTimeout(settling)
        clearTimeout(arriving)
        clearTimeout(returning)
        clearTimeout(waiting)
        if (frame != null) cancelAnimationFrame(frame)
        holdHeaderGlass(page, false)
      }
    },
    opened: () => {
      if (want === 0) close()
      else apply()
    },
    laidOut: event => {
      const { y, height: tallness } = event.nativeEvent.layout
      laid = tallness
      top.value = y
      // Android lays out in whole pixels, so the two are seldom equal.
      if (Math.abs(laid - want) > 1) return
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
