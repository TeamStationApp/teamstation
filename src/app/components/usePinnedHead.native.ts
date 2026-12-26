import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { LayoutChangeEvent, View } from 'react-native'
import type Animated from 'react-native-reanimated'
import {
  runOnJS,
  runOnUI,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue
} from 'react-native-reanimated'

import type { EaseContent, ShowView } from './contentEase'
import { markPinned } from './pinnedGlass'
import {
  anchored,
  AT_END,
  AT_REST,
  cardOffset,
  glassCarried,
  glassFloor,
  glassGrowth,
  type HeadState,
  IN_STEP,
  leading,
  markCard,
  pillsOffset,
  pinnedBandRef,
  type PinnedHead,
  type PinnedHeadOptions,
  rowAnchored,
  scrolled,
  spacerFor
} from './pinnedHead'

export type { PinnedHead, PinnedHeadOptions }

/**
 * Room laid after a tab while it lands: more than any team's division is tall,
 * and nothing a reader can reach, since the tab is anchored within a frame or
 * two and the room then shrinks to what it needs.
 */
const PROVISIONAL_ROOM = 20000

/** Where the last scroll left the page, as `onPosition` is told. */
const UNPLACED = 0
const AT_PAGE_END = 1
const MOVED_UP = 2

/** For how many frames, at the most, a page is sent to its end again. */
const ARRIVING = 30

/** What the anchor needs to know, each from its own `onLayout`. */
interface Measured {
  viewport?: number
  pinAt?: number
  /** The tab's content: its top in the column, and its height. */
  content?: { y: number; height: number }
  /** Which tab `content` was measured for. */
  contentTab?: string
  /** The next game's top inside its section, and the section's in the content. */
  rowY?: number
  sectionY?: number
}

/**
 * A card that scrolls away under the header and pills that stay pinned under
 * it, with a selected tab scrolled to where it should start without moving
 * either: the phone's half (`usePinnedHead.ts` is the browser's).
 *
 * **Clamped translates, not `stickyHeaderIndices`.** The header is glass and
 * overlays the scroll view, so a sticky header would dock behind it, as
 * `GameWatchLayout.native.tsx` found. The two bands are translated instead, on
 * the animation thread, from the head the scroll handler keeps there.
 *
 * **Anchored after layout.** A selected tab is not where it can be measured
 * until it has been laid out, so the anchor waits for its content's
 * `onLayout` (and on the schedule the next game's), makes room after it, and
 * only then scrolls — in one worklet that sets the head and calls `scrollTo`,
 * so the jump and the head cannot be seen apart. Until then the head holds
 * still: Android clamps a scroll view whose content shrinks under it and
 * reports that as a scroll, and that scroll must not move the card.
 */
/** How long after the last ease the head sizes the page again. */
const EASE_SETTLE_MS = 32

/** The longest a scroll to a view (`show`) takes, on either phone. */
const SHOW_MS = 600

export function usePinnedHead(options: PinnedHeadOptions): PinnedHead {
  const latest = useRef(options)
  latest.current = options

  const y = useSharedValue(0)
  const collapse = useSharedValue(0)
  const pinAt = useSharedValue(0)
  /** True while a selected tab waits to be anchored. */
  const holding = useSharedValue(true)
  /**
   * Where an anchor sent the page, until it has stayed there. Fabric reports
   * a new tab's layout before the UI thread has mounted it, so a jump can be
   * clamped to the old content's height; a scroll that lands anywhere else
   * in this window is sent back. -1 when no jump is being kept.
   */
  const jumpTo = useSharedValue(-1)
  /** Where the page last said it is, wherever the head has it. */
  const offset = useSharedValue(0)
  /** The release whose page is still on its way to the end; 0, none. */
  const arriving = useSharedValue(0)
  const releases = useRef(0)
  /** A finger is on the page. */
  const dragging = useSharedValue(false)
  // A finger has been on the page since its last jump, though it may have
  // lifted, the page still coasting.
  const touched = useSharedValue(false)
  /** Where the page could scroll to at the last scroll: its end. */
  const pageEnd = useSharedValue(0)
  /**
   * The page was taken in hand after a tab was selected and before it was
   * anchored. The anchor then gives way: the tab is not jumped back to its
   * start under somebody who is already scrolling it.
   */
  const takenOver = useSharedValue(false)
  const scrollRef = useAnimatedRef<Animated.ScrollView>()
  /**
   * The page's end with no room kept after the content, for `onPosition`:
   * -1 until a tab has been anchored. Only read while a screen asks where
   * the page is (`reporting`).
   */
  const contentEnd = useSharedValue(-1)
  const reporting = useSharedValue(options.onPosition != null)
  /** The class of the last scroll `onPosition` was told of, and its end. */
  const placed = useSharedValue(UNPLACED)
  const placedEnd = useSharedValue(-1)
  /**
   * `scrollToEnd` let the room go: a page pulled back to its new end is not
   * a shrink to undo. Until a finger takes the page, the room has gone, or
   * the page stops following its end.
   */
  const releasing = useSharedValue(false)
  /**
   * The room the page keeps for Android's keyboard (`KeyboardRoom`), which
   * the page's layout writes: 0 and false wherever it makes none.
   */
  const keyboardHeld = useSharedValue(0)
  const keyboardShrinking = useSharedValue(false)
  /** Where the keyboard takes the page next (`KeyboardRoom`). */
  const lead = useSharedValue<number | undefined>(undefined)

  /** The head as a tab was selected, until that tab has been anchored. */
  const pending = useRef<HeadState | undefined>(AT_REST)
  const measured = useRef<Measured>({})
  /** The room the jump waits for, once the anchor has asked for it. */
  const growing = useRef<{ room: number; jump: () => void } | undefined>(
    undefined
  )
  const [space, setSpace] = useState(0)
  const spaceNow = useRef(0)
  spaceNow.current = space
  const [, setGeneration] = useState(0)
  /** The last anchor's sizes, for sizing the room again after a drag. */
  const lastAnchor = useRef<
    | { offset: number; reach: number; contentBottom: number; viewport: number }
    | undefined
  >(undefined)
  /** True once a taken-over page still has the landing room under it. */
  const roomAfterDrag = useSharedValue(false)
  /**
   * A row anchor, held until a finger takes the page: the head it was
   * anchored from. Rows above it that settle their height after it lands
   * would otherwise carry it away, and the room kept for the page would leave
   * empty space under the last row.
   */
  const rowFrom = useRef<{ y: number; collapse: number } | undefined>(undefined)
  const holdRow = useSharedValue(false)
  // The room opens for a field the page then scrolls to: a jump still being
  // kept would send the page back from it, so it ends, as for a finger.
  useAnimatedReaction(
    () => keyboardHeld.value,
    (now, before) => {
      if (before == null || now <= before) return
      jumpTo.value = -1
      holdRow.value = false
    }
  )
  /** `tryAnchor`, for the callbacks written above it. */
  const anchorAgain = useRef<() => void>(() => undefined)
  /** Still held on its row: anchor on it again, as it is laid out now. */
  const reanchor = useCallback((): boolean => {
    if (!holdRow.value || rowFrom.current == null) return false
    if (pending.current != null || growing.current != null) return true
    pending.current = rowFrom.current
    anchorAgain.current()
    return true
  }, [holdRow])
  /** `release`, for the callbacks written above it. */
  const releaseRef = useRef<(animated: boolean) => void>(() => undefined)
  /** A `scrollToEnd` asked for while a tab waited to be anchored. */
  const endAfterAnchor = useRef<boolean | undefined>(undefined)
  /** Timers a jump leaves running; the next select, jump or unmount ends them. */
  const timers = useRef<Array<ReturnType<typeof setTimeout>>>([])
  const clearTimers = useCallback((): void => {
    for (const timer of timers.current) clearTimeout(timer)
    timers.current = []
    arriving.value = 0
  }, [arriving])
  useEffect(() => clearTimers, [clearTimers])

  /**
   * The page was taken in hand before its tab was anchored, and has come to
   * rest: the room shrinks now, sized for wherever the finger left it.
   */
  const settleRoom = useCallback(
    (at: number): void => {
      const sizes = lastAnchor.current
      if (sizes == null) return
      setSpace(
        spacerFor(
          // Less the keyboard's room, which goes with the keyboard.
          Math.max(sizes.reach, at - keyboardHeld.value),
          sizes.contentBottom,
          sizes.viewport
        )
      )
    },
    [keyboardHeld]
  )
  const settleSoon = useCallback((): void => {
    timers.current.push(
      setTimeout(() => {
        settleRoom(y.value)
      }, 400)
    )
  }, [settleRoom, y])

  const notify = useCallback(() => {
    latest.current.onScroll()
  }, [])
  const report = useCallback((at: number, end: number) => {
    latest.current.onPosition?.({ y: at, end })
  }, [])
  useEffect(() => {
    reporting.value = options.onPosition != null
  })
  /**
   * The content eases under a page that follows its end: each scroll,
   * the content's own clamp included, is the page keeping up with it, not
   * a shrink to put back.
   */
  const followEase = useSharedValue(false)
  // No longer following its end (a line opened to read): neither a release
  // still settling nor content still easing excuses a shrink any more, which
  // is put back as any other, and where the page is is told again at the next
  // scroll, so a page left at its end follows again when it is next scrolled
  // there.
  const followEnd = options.followEnd === true
  // Whether the page follows its end now: the caller's live read where it
  // gives one (a scroll up a moment ago, before it renders again), else the
  // option as last rendered.
  const followingEnd = (): boolean =>
    latest.current.followsEnd?.() ?? latest.current.followEnd === true
  useEffect(() => {
    if (followEnd) return
    releasing.value = false
    followEase.value = false
    placed.value = UNPLACED
  }, [followEase, followEnd, placed, releasing])

  /** When the last ease told by the content ends, and the timer for it. */
  const easingUntil = useRef(0)
  const easeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** Eases told to hold the page past their time, and not yet ended. */
  const easesHeld = useRef(0)
  useEffect(
    () => () => {
      if (easeTimer.current != null) clearTimeout(easeTimer.current)
      easeTimer.current = undefined
    },
    []
  )
  const easingNow = useCallback(
    (): boolean => easeTimer.current != null && pending.current == null,
    []
  )
  /** A release was held back for a finger on the page. */
  const releaseHeld = useRef(false)

  /**
   * The finger has lifted from a page whose release it held back: a page
   * still following its end goes to it now.
   */
  const afterDrag = useCallback((): void => {
    if (!releaseHeld.current) return
    releaseHeld.current = false
    if (followingEnd() && !easingNow()) releaseRef.current(false)
  }, [easingNow])

  /**
   * The page was pulled back from `back` by `lost` because its content shrank
   * under it — a filter that leaves less to show — while it sat at its end:
   * the room grows by what the content lost, and the page goes back, with
   * the head where it was.
   */
  const restore = useCallback(
    (back: number, lost: number): void => {
      if (pending.current != null || growing.current != null) return
      // Following its end: left at the new end, with no room under it; while
      // the content eases, that is done once the ease is over.
      if (followingEnd()) {
        if (!easingNow()) releaseRef.current(false)
        return
      }
      if (latest.current.letsGo?.() === true) {
        releaseRef.current(false)
        return
      }
      const room = spaceNow.current + lost
      const jump = (): void => {
        growing.current = undefined
        // Kept, and sent again, as an anchor's jump is: the room can be
        // reported before it is mounted, and a jump into it then clamped.
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- as below
        runOnUI((to: number) => {
          'worklet'
          jumpTo.value = dragging.value ? -1 : to
          scrollTo(scrollRef, 0, to, false)
        })(back)
        for (const delay of [50, 150, 300, 600]) {
          timers.current.push(
            setTimeout(() => {
              // eslint-disable-next-line @typescript-eslint/no-deprecated -- as below
              runOnUI(() => {
                'worklet'
                if (jumpTo.value >= 0)
                  scrollTo(scrollRef, 0, jumpTo.value, false)
              })()
            }, delay)
          )
        }
        timers.current.push(
          setTimeout(() => {
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- as below
            runOnUI(() => {
              'worklet'
              jumpTo.value = -1
            })()
          }, 900)
        )
      }
      growing.current = { room, jump }
      setSpace(room)
      timers.current.push(
        setTimeout(() => {
          if (growing.current?.jump === jump) jump()
        }, 250)
      )
    },
    [dragging, easingNow, jumpTo, scrollRef]
  )

  const onScroll = useAnimatedScrollHandler({
    onBeginDrag: () => {
      // A finger on the page: from here the page goes where it is taken.
      dragging.value = true
      touched.value = true
      // The page goes where the finger takes it, and is told so: a drag up
      // stops the following even while the content eases.
      followEase.value = false
      holdRow.value = false
      jumpTo.value = -1
      releasing.value = false
      if (holding.value) takenOver.value = true
    },
    onEndDrag: () => {
      dragging.value = false
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- as below
      runOnJS(afterDrag)()
      // A drag with no fling after it ends here; a fling ends below.
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- as below
      if (roomAfterDrag.value) runOnJS(settleSoon)()
    },
    onMomentumEnd: event => {
      if (!roomAfterDrag.value) return
      roomAfterDrag.value = false
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- as below
      runOnJS(settleRoom)(event.contentOffset.y)
    },
    onScroll: event => {
      const next = event.contentOffset.y
      offset.value = next
      if (jumpTo.value >= 0 && Math.abs(next - jumpTo.value) > 1) {
        // A clamped native command can synchronously emit another scroll.
        // Retrying here recurses before Fabric can mount the landing room.
        // The bounded anchor/restore timers retry once layout can catch up.
        return
      }
      // Pulled back to the new end of content that shrank under a page at
      // rest: not a scroll anybody made, so the head stays where it is and
      // the page is put back. The end itself moved, which a bounce at the
      // end, springing back to the same place, never does.
      const end = event.contentSize.height - event.layoutMeasurement.height
      const shrank = end < pageEnd.value - 1
      pageEnd.value = end
      // The released room has gone, and the page is at its end.
      if (releasing.value && end <= contentEnd.value + 1)
        releasing.value = false
      if (
        shrank &&
        // The keyboard's room closing under a page scrolled into it: the
        // page comes down with its end, the head in step.
        !keyboardShrinking.value &&
        !followEase.value &&
        !releasing.value &&
        !holding.value &&
        !dragging.value &&
        next < y.value - 1 &&
        next >= end - 1
      ) {
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- as below
        runOnJS(restore)(y.value, y.value - next)
        return
      }
      const before = y.value
      if (holding.value) {
        y.value = next
      } else {
        const head = scrolled({ y: y.value, collapse: collapse.value }, next)
        y.value = head.y
        collapse.value = head.collapse
      }
      // The hand-off measures the card on this same thread, but it has to be
      // told when.
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- scheduleOnRN takes its arguments directly rather than returning a function, as in GameWatchLayout.native.tsx
      runOnJS(notify)()
      // Where the page is, only as it changes class (at its end, moved up)
      // or reaches an end that moved: a fling calls JS no more than that.
      // A page keeping up with easing content is still at its end: the
      // settle tells where it came to rest, once.
      if (reporting.value && contentEnd.value >= 0 && !followEase.value) {
        const last = contentEnd.value
        // Up by more than a point in one event, or by any amount from an
        // end that has not moved: a slow drag up from the end moves less
        // than a point an event, and a release's own scroll down to a new
        // end is neither.
        const kind =
          next >= last - AT_END
            ? AT_PAGE_END
            : next < before - 1 ||
                (next < before && Math.abs(last - placedEnd.value) <= 1)
              ? MOVED_UP
              : placed.value
        if (
          kind !== placed.value ||
          (kind === AT_PAGE_END && Math.abs(last - placedEnd.value) > 1)
        ) {
          placed.value = kind
          placedEnd.value = last
          // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
          runOnJS(report)(next, last)
        }
      }
    }
  })

  const cardStyle = useAnimatedStyle(() => ({
    ...(lead.value == null ? undefined : IN_STEP),
    transform: [
      {
        translateY: cardOffset(
          leading({ y: y.value, collapse: collapse.value }, lead.value)
        )
      }
    ]
  }))
  // Whether the band carries the header's glass (`glassCarried`,
  // `pinnedGlass`), reported only while this scene is the stack's top: a
  // band pinned beneath a pushed screen leaves that screen's header alone.
  const glassKey = useRef({}).current
  /** What the reaction last said: it says nothing again after a Back. */
  const grown = useRef(false)
  /**
   * Whether this scene is the stack's top, as the pill band last said
   * (`setTop`): read there rather than here, so a push re-renders the band
   * and not the whole screen.
   */
  const topRef = useRef(true)
  // Becoming the top or ceasing to be is a handback, which fades.
  const setTop = useCallback(
    (top: boolean): void => {
      topRef.current = top
      if (!mounted.current) return
      markPinned(glassKey, grown.current && top, true)
    },
    [glassKey]
  )
  /**
   * Whether the scene is mounted: a change the reaction sent in the frame
   * before it unmounted lands after the cleanup's let-go, and must not put
   * back a key nothing would remove.
   */
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      markPinned(glassKey, false)
    }
  }, [glassKey])
  // Through a function made here: an object handed to `runOnJS` arrives as
  // a copy, which is not the key the band looks itself up by.
  const reportPinned = useCallback(
    (on: boolean): void => {
      grown.current = on
      if (!mounted.current) return
      markPinned(glassKey, on && topRef.current)
    },
    [glassKey]
  )
  /** The pill band's height, as last laid out. */
  const bandLaid = useSharedValue(0)
  /**
   * A band with something pinned below its pills is as tall as the two in
   * every frame, not a layout event later: the pills' own height (-1 for a
   * band with nothing below them) and what is drawn there now (`Reveal`'s
   * `drawn`: below 0 where only the layout knows).
   */
  const pillsHeight = useSharedValue(-1)
  const pillsLaid = useRef(-1)
  const underDrawn = useSharedValue(0)
  const bandHeight = useDerivedValue(() =>
    pillsHeight.value >= 0 && underDrawn.value >= 0
      ? pillsHeight.value + underDrawn.value
      : bandLaid.value
  )
  /** What the glass grows over: the pills alone, whatever is below them. */
  const glassTravel = useDerivedValue(() =>
    pillsHeight.value >= 0 ? pillsHeight.value : bandLaid.value
  )
  const keyboardRoom = useMemo(
    () => ({
      held: keyboardHeld,
      shrinking: keyboardShrinking,
      lead,
      pinned: bandHeight
    }),
    [bandHeight, keyboardHeld, keyboardShrinking, lead]
  )
  const headerHeight = useSharedValue(options.headerHeight)
  useEffect(() => {
    headerHeight.value = options.headerHeight
  }, [headerHeight, options.headerHeight])
  useAnimatedReaction(
    () =>
      glassCarried(
        leading({ y: y.value, collapse: collapse.value }, lead.value),
        pinAt.value,
        glassTravel.value
      ),
    (now, before) => {
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- as notify below: scheduleOnRN takes its arguments directly
      if (now !== before) runOnJS(reportPinned)(now)
    }
  )
  // The pane of the header's glass the band grows down over itself, frame
  // by frame with the page (`glassGrowth`).
  const glassStyle = useAnimatedStyle(() => {
    const band = bandHeight.value
    const { reach, progress } = glassGrowth(
      leading({ y: y.value, collapse: collapse.value }, lead.value),
      pinAt.value,
      glassTravel.value
    )
    return {
      top: -(headerHeight.value + reach),
      height: headerHeight.value + progress * band
    }
  })
  // The band's page below the pane, where the pane has not reached yet.
  const floorStyle = useAnimatedStyle(() => {
    const band = bandHeight.value
    return {
      top: glassFloor(
        glassGrowth(
          leading({ y: y.value, collapse: collapse.value }, lead.value),
          pinAt.value,
          glassTravel.value
        ),
        band
      )
    }
  })
  const pillsShift = useDerivedValue(() =>
    pillsOffset(
      leading({ y: y.value, collapse: collapse.value }, lead.value),
      pinAt.value
    )
  )
  const pillStyle = useAnimatedStyle(() => ({
    ...(lead.value == null ? undefined : IN_STEP),
    transform: [{ translateY: pillsShift.value }]
  }))

  /**
   * A tab already anchored whose content, or card, has changed height since:
   * its room is sized again for the same anchor, as the browser's
   * ResizeObserver does, so the page still stops where the pills pin over it.
   */
  const resizeRoom = useCallback((): void => {
    if (reanchor()) return
    const anchor = lastAnchor.current
    const { viewport, pinAt: pin, content } = measured.current
    if (pending.current != null || roomAfterDrag.value) return
    if (anchor == null || viewport == null || pin == null || content == null)
      return
    // Following its end: the page goes to the new end, with no room kept.
    if (followingEnd()) {
      releaseRef.current(false)
      return
    }
    const { headerHeight, tail } = latest.current
    const contentBottom = headerHeight + content.y + content.height + tail
    lastAnchor.current = {
      offset: anchor.offset,
      reach: anchor.offset + pin,
      contentBottom,
      viewport
    }
    // Kept here too: the shared value reads as it was until the UI thread has
    // the new one.
    const end = Math.max(anchor.offset + pin, contentBottom - viewport)
    contentEnd.value = end
    // Nothing left to read where the page is: it comes back with the end. A
    // page at the end is told of there, with no scroll to say so.
    if (latest.current.letsGo?.() === true && y.value >= end - AT_END) {
      releaseRef.current(false)
      return
    }
    // And room for where the page is, so shrinking content cannot pull it;
    // the keyboard's room holds its own part of that.
    setSpace(
      Math.max(
        spacerFor(anchor.offset + pin, contentBottom, viewport),
        spacerFor(y.value - keyboardHeld.value, contentBottom, viewport)
      )
    )
  }, [contentEnd, keyboardHeld, reanchor, roomAfterDrag, y])

  /** The hand-off's ref, forwarded as it is now, whatever it was before. */
  const cardRef = useCallback(
    (node: unknown): void => {
      if (node != null) markCard(node, { y, collapse })
      const extra = latest.current.cardRef
      if (typeof extra === 'function') extra(node as never)
      else if (extra != null) {
        ;(extra as { current: unknown }).current = node
      }
    },
    [y, collapse]
  )

  /** Runs the pending anchor once everything it needs has been laid out. */
  const tryAnchor = useCallback((): void => {
    const from = pending.current
    const { ready, anchorOnRow, headerHeight, tail } = latest.current
    const { viewport, pinAt: pin, content, rowY } = measured.current
    if (from == null || !ready || growing.current != null) return
    if (viewport == null || pin == null || content == null) return
    if (anchorOnRow && rowY == null) return
    const contentBottom = headerHeight + content.y + content.height + tail
    const target = anchorOnRow
      ? rowAnchored(
          from,
          (measured.current.sectionY ?? 0) + (rowY ?? 0),
          pin,
          contentBottom,
          viewport
        )
      : anchored(from, 0, pin)
    // A tab at its top keeps room to drag up until the pills pin; a row
    // anchor keeps none past where it lands.
    const reach = anchorOnRow ? target.y : pin
    const offset = reach - pin
    const jump = (): void => {
      growing.current = undefined
      pending.current = undefined
      clearTimers()
      lastAnchor.current = {
        offset,
        reach,
        contentBottom,
        viewport
      }
      contentEnd.value = Math.max(reach, contentBottom - viewport)
      // Held on its row until a finger takes the page, unless one already has.
      rowFrom.current = anchorOnRow && !takenOver.value ? from : undefined
      holdRow.value = rowFrom.current != null
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- scheduleOnUI lives in react-native-worklets, which reanimated does not re-export
      runOnUI((to: number, held: number, room: number) => {
        'worklet'
        holding.value = false
        if (takenOver.value) {
          // Left where the finger put it, with the head as it was held. The
          // landing room stays until the page comes to rest, then shrinks
          // for where it is: shrinking now could clamp it under the finger.
          takenOver.value = false
          collapse.value = Math.min(held, Math.max(0, y.value))
          roomAfterDrag.value = true
          if (!dragging.value) {
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
            runOnJS(settleSoon)()
          }
          return
        }
        y.value = to
        collapse.value = held
        // A finger already on the page as it jumps has it still.
        touched.value = dragging.value
        // Kept only when nobody is dragging: a tab tapped and the page
        // grabbed at once still jumps, and then goes where it is taken.
        jumpTo.value = dragging.value ? -1 : to
        scrollTo(scrollRef, 0, to, false)
        // Only the room the tab needs, now the page is where it belongs: that
        // room holds the target, so shrinking to it cannot clamp the page.
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
        runOnJS(setSpace)(room)
      })(target.y, target.collapse, room)
      // Sent again while the new tab mounts, in case the first was clamped
      // and no scroll followed to say so; then let the page go.
      for (const delay of [50, 150, 300, 600]) {
        timers.current.push(
          setTimeout(() => {
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
            runOnUI(() => {
              'worklet'
              if (jumpTo.value >= 0) scrollTo(scrollRef, 0, jumpTo.value, false)
            })()
          }, delay)
        )
      }
      timers.current.push(
        setTimeout(() => {
          // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
          runOnUI(() => {
            'worklet'
            jumpTo.value = -1
            // A pixel and back: a scroll, which writes the page's offset into
            // Fabric's record of it again. A commit made while the new tab
            // came in can put that record back to where the page was before
            // the jump, while the page itself stays put, and `measure`
            // reads the record: the header's title handoff then measured the
            // card as if the page had never moved. Only on a page left where
            // it landed (not taken by a finger since, nor coasting from one),
            // not held on a row, with somewhere to go, and with the head in
            // step with it, which the two scrolls then leave exactly as it
            // was.
            if (
              !touched.value &&
              !holdRow.value &&
              y.value >= 1 &&
              collapse.value >= y.value
            ) {
              const at = y.value
              scrollTo(scrollRef, 0, at - 1, false)
              scrollTo(scrollRef, 0, at, false)
            }
          })()
        }, 900)
      )
      // And the screen is told the page has landed, once the record has
      // caught up: one already where it belongs sent no scroll to say so.
      timers.current.push(setTimeout(notify, 1050))
      notify()
      // A `scrollToEnd` asked for while the tab waited: now it has landed.
      const toEnd = endAfterAnchor.current
      if (toEnd != null) {
        endAfterAnchor.current = undefined
        releaseRef.current(toEnd)
      }
    }
    const room = spacerFor(reach, contentBottom, viewport)
    // Room for the jump first, then the jump. Room within a pixel of what is
    // laid out already lays out to nothing new, so no layout would say so.
    const needed = Math.max(spaceNow.current, room)
    if (needed - spaceNow.current < 1) {
      jump()
    } else {
      growing.current = { room: needed, jump }
      setSpace(needed)
      // And if no layout says so at all, jump anyway.
      timers.current.push(
        setTimeout(() => {
          if (growing.current?.jump === jump) jump()
        }, 250)
      )
    }
  }, [
    clearTimers,
    collapse,
    contentEnd,
    dragging,
    holdRow,
    holding,
    jumpTo,
    notify,
    roomAfterDrag,
    scrollRef,
    settleSoon,
    takenOver,
    touched,
    y
  ])

  anchorAgain.current = tryAnchor

  /**
   * The page sent to its end with only the room the anchor needs after the
   * content: none kept for where the page was. The end is recorded as the
   * head's, and a page pulled back to it as the room goes is not taken for a
   * shrink to undo.
   *
   * The content's layout is told before it is on the screen, and a scroll to
   * its end is then cut off where the page used to end: the page is sent again
   * in every frame until it stands there. A release that comes meanwhile does
   * the same for the end as it is by then, though asked to glide: a glide is
   * cut off too, and is never sent again.
   */
  const release = useCallback(
    (animated: boolean): void => {
      // A finger on the page keeps it, and the head where it is: content
      // growing under a drag up neither pulls the page back to the end nor
      // records it as there. The drag's own scrolls say where it is.
      if (dragging.value) {
        releaseHeld.current = true
        return
      }
      releaseHeld.current = false
      const anchor = lastAnchor.current
      const { viewport, pinAt: pin, content } = measured.current
      if (anchor == null || viewport == null || pin == null || content == null)
        return
      const { headerHeight, tail } = latest.current
      const contentBottom = headerHeight + content.y + content.height + tail
      const reach = anchor.offset + pin
      lastAnchor.current = {
        offset: anchor.offset,
        reach,
        contentBottom,
        viewport
      }
      const end = Math.max(reach, contentBottom - viewport)
      contentEnd.value = end
      rowFrom.current = undefined
      holdRow.value = false
      growing.current = undefined
      clearTimers()
      const mine = ++releases.current
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
      runOnUI((to: number, asked: boolean) => {
        'worklet'
        const smooth =
          asked &&
          !(
            releasing.value &&
            jumpTo.value >= 0 &&
            Math.abs(offset.value - jumpTo.value) > 1
          )
        releasing.value = true
        roomAfterDrag.value = false
        placed.value = AT_PAGE_END
        placedEnd.value = to
        if (smooth) {
          // Its own scrolls carry the head on, as a finger's would.
          jumpTo.value = -1
        } else {
          const head = scrolled({ y: y.value, collapse: collapse.value }, to)
          y.value = head.y
          collapse.value = head.collapse
          jumpTo.value = dragging.value ? -1 : to
        }
        // A finger on the page keeps it: content growing under a drag up
        // does not pull it back to the end.
        if (dragging.value) return
        scrollTo(scrollRef, 0, to, smooth)
        if (smooth) return
        arriving.value = mine
        const arrive = (frames: number): void => {
          // Another release's, let go of, or in a finger's hands meanwhile.
          if (arriving.value !== mine || jumpTo.value < 0) return
          if (frames === 0 || Math.abs(offset.value - jumpTo.value) <= 1) return
          scrollTo(scrollRef, 0, jumpTo.value, false)
          requestAnimationFrame(() => {
            arrive(frames - 1)
          })
        }
        requestAnimationFrame(() => {
          arrive(ARRIVING)
        })
      })(end, animated)
      setSpace(spacerFor(reach, contentBottom, viewport))
      // Sent again while the room settles, in case the first was clamped. At
      // last a page that stands there goes a pixel up and back: its head was
      // drawn there before it came, and a commit that brought the content in
      // meanwhile can have put that drawing back, with no scroll since to
      // draw it again. Past the pins, where the two change nothing else.
      const again = (last: boolean): void => {
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
        runOnUI(() => {
          'worklet'
          const at = jumpTo.value
          if (at < 0) return
          if (
            last &&
            at >= 1 &&
            Math.abs(offset.value - at) <= 1 &&
            collapse.value > pinAt.value
          )
            scrollTo(scrollRef, 0, at - 1, false)
          scrollTo(scrollRef, 0, at, false)
        })()
      }
      for (const delay of [50, 150, 300, 600])
        timers.current.push(
          setTimeout(() => {
            again(delay === 600)
          }, delay)
        )
      timers.current.push(
        setTimeout(() => {
          again(true)
          // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
          runOnUI(() => {
            'worklet'
            // It never got there: the head goes back to where the page is.
            if (jumpTo.value >= 0 && Math.abs(offset.value - jumpTo.value) > 1)
              y.value = offset.value
            jumpTo.value = -1
            releasing.value = false
          })()
        }, 900)
      )
      notify()
      report(end, end)
    },
    [
      arriving,
      clearTimers,
      collapse,
      contentEnd,
      dragging,
      holdRow,
      jumpTo,
      notify,
      offset,
      pinAt,
      placed,
      placedEnd,
      releasing,
      report,
      roomAfterDrag,
      scrollRef,
      y
    ]
  )
  releaseRef.current = release

  /**
   * A box in the content, or in the card above it, starts to ease its height
   * by `change` over `ms`. A shrink gets its room now, so the page is not
   * pulled up under the viewer as the content goes, and boxes that shrink in
   * one commit each add theirs; once the last ease ends, the room is sized
   * once for where everything came to rest. One that `holds` ends as it says,
   * `ms` at the least: on a slow phone it is still going when its time is up.
   * A tab waiting to be anchored has room enough, and is anchored without
   * waiting for it.
   */
  const easeContent = useCallback<EaseContent>(
    (change, ms, holds = false) => {
      easingUntil.current = Math.max(easingUntil.current, Date.now() + ms)
      const waiting = pending.current != null || lastAnchor.current == null
      const following = !waiting && followingEnd()
      if (change < 0 && !following && !waiting) {
        // Counted here as well: the next box may tell before a render does.
        spaceNow.current -= change
        setSpace(spaceNow.current)
      }
      if (following) {
        // A release's re-sends would take the page back to the end it knew.
        clearTimers()
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
        runOnUI(() => {
          'worklet'
          jumpTo.value = -1
          followEase.value = true
        })()
      }
      if (easeTimer.current != null) clearTimeout(easeTimer.current)
      const settle = (): void => {
        const left = easingUntil.current - Date.now()
        if (left > 0) {
          easeTimer.current = setTimeout(settle, left + EASE_SETTLE_MS)
          return
        }
        // Still easing: the last to end settles it.
        if (easesHeld.current > 0) return
        easeTimer.current = undefined
        followEase.value = false
        tryAnchor()
        resizeRoom()
      }
      easeTimer.current = setTimeout(
        settle,
        easingUntil.current - Date.now() + EASE_SETTLE_MS
      )
      if (!holds) return undefined
      easesHeld.current++
      let ended = false
      return () => {
        if (ended) return
        ended = true
        easesHeld.current--
        if (easesHeld.current > 0 || easeTimer.current == null) return
        clearTimeout(easeTimer.current)
        easeTimer.current = setTimeout(
          settle,
          Math.max(0, easingUntil.current - Date.now()) + EASE_SETTLE_MS
        )
      }
    },
    [clearTimers, followEase, jumpTo, resizeRoom, tryAnchor]
  )

  const contentRef = useRef<React.ComponentRef<typeof View> | null>(null)
  /**
   * A view of the content whose top has gone up under the pills comes back to
   * just below them, with room for the page however short the content gets
   * meanwhile. Not while a tab lands or a finger has the page.
   */
  const show = useCallback<ShowView>(
    (view, animated) => {
      const content = contentRef.current
      const { pinAt: pin, content: laid } = measured.current
      if (pending.current != null || lastAnchor.current == null) return
      if (content == null || laid == null || pin == null) return
      if (dragging.value) return
      const offset =
        view.getBoundingClientRect().top - content.getBoundingClientRect().top
      const head = { y: y.value, collapse: collapse.value }
      const to = anchored(head, offset, pin)
      if (head.y <= to.y + 1) return
      rowFrom.current = undefined
      holdRow.value = false
      growing.current = undefined
      clearTimers()
      easeContent(-laid.height, SHOW_MS)
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
      runOnUI((at: number, held: number) => {
        'worklet'
        jumpTo.value = -1
        // Eased, its own scrolls carry the head on, as a finger's would.
        if (!animated) {
          y.value = at
          collapse.value = held
        }
        scrollTo(scrollRef, 0, at, animated)
      })(to.y, to.collapse)
    },
    [
      clearTimers,
      collapse,
      dragging,
      easeContent,
      holdRow,
      jumpTo,
      scrollRef,
      y
    ]
  )

  /**
   * During an ease the page's end is kept up to date, frame by frame, on the
   * UI thread alone, and a page that follows its end is kept at it, as one
   * held on its row is kept on that: no room is sized and nothing is told.
   */
  const followGrowth = useCallback((): void => {
    const anchor = lastAnchor.current
    const { viewport, pinAt: pin, content, rowY, sectionY } = measured.current
    if (anchor == null || viewport == null || pin == null || content == null)
      return
    const { headerHeight, tail } = latest.current
    const contentBottom = headerHeight + content.y + content.height + tail
    const held =
      holdRow.value && rowFrom.current != null && rowY != null
        ? rowAnchored(
            rowFrom.current,
            (sectionY ?? 0) + rowY,
            pin,
            contentBottom,
            viewport
          )
        : undefined
    const end = Math.max(
      held?.y ?? anchor.offset + pin,
      contentBottom - viewport
    )
    lastAnchor.current = { ...anchor, contentBottom }
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- as above
    runOnUI((to: number, follow: boolean, row: number, up: number) => {
      'worklet'
      contentEnd.value = to
      if (dragging.value) return
      if (follow) scrollTo(scrollRef, 0, to, false)
      else if (row >= 0 && Math.abs(row - y.value) >= 1) {
        y.value = row
        collapse.value = up
        // The anchor's own re-sends go where the row is now.
        if (jumpTo.value >= 0) jumpTo.value = row
        scrollTo(scrollRef, 0, row, false)
      }
    })(end, followingEnd(), held?.y ?? -1, held?.collapse ?? 0)
  }, [collapse, contentEnd, dragging, holdRow, jumpTo, scrollRef, y])

  const scrollToEnd = useCallback((animated: boolean): void => {
    if (pending.current != null) {
      endAfterAnchor.current = animated
      return
    }
    releaseRef.current(animated)
  }, [])

  const tellPosition = useCallback((): void => {
    if (contentEnd.value >= 0) report(y.value, contentEnd.value)
  }, [contentEnd, report, y])

  // A tab selected again, already laid out, needs no new layout to anchor;
  // the first load waits here for its data.
  useLayoutEffect(() => {
    tryAnchor()
  })

  const select = useCallback(
    (tab: string): void => {
      pending.current = { y: y.value, collapse: collapse.value }
      holding.value = true
      endAfterAnchor.current = undefined
      // A new tab: where its page ends is not known until it is anchored.
      contentEnd.value = -1
      placed.value = UNPLACED
      releasing.value = false
      takenOver.value = false
      roomAfterDrag.value = false
      holdRow.value = false
      rowFrom.current = undefined
      growing.current = undefined
      clearTimers()
      // A tab other than the one measured lays out anew before it anchors —
      // also when it is already showing, selected after the address moved it.
      if (tab !== measured.current.contentTab) {
        measured.current = {
          ...measured.current,
          content: undefined,
          rowY: undefined,
          sectionY: undefined
        }
      }
      // Room for wherever the page is now and for wherever the new tab will
      // anchor, whatever its height: the scroll view cannot clamp while the
      // new content lands, and the anchor can jump on the tab's first layout
      // rather than wait a second one for room. It shrinks to what the tab
      // needs once the page is there.
      setSpace(y.value + PROVISIONAL_ROOM)
      setGeneration(generation => generation + 1)
    },
    [
      clearTimers,
      collapse,
      contentEnd,
      holdRow,
      holding,
      placed,
      releasing,
      roomAfterDrag,
      takenOver,
      y
    ]
  )

  return useMemo(
    () => ({
      screen: {
        onScroll,
        scrollRef,
        keyboardRoom,
        onLayout: (event: LayoutChangeEvent) => {
          measured.current.viewport = event.nativeEvent.layout.height
          tryAnchor()
        }
      },
      cardBand: { ref: cardRef, style: cardStyle, ease: easeContent },
      pillBand: {
        ref: pinnedBandRef,
        style: pillStyle,
        glassKey,
        glassStyle,
        floorStyle,
        setTop,
        handleLayout: (event: LayoutChangeEvent) => {
          bandLaid.value = event.nativeEvent.layout.height
          const at = event.nativeEvent.layout.y
          measured.current.pinAt = at
          pinAt.value = at
          // A card easing its height moves the pills on every frame. The
          // content moves with them, and keeps the page up (below).
          if (easingNow()) return
          tryAnchor()
          // Sized once the ease is over, a card's or that of what is pinned
          // below the pills: until then the room it was given for a shrink
          // would be taken back from under it.
          if (!easingNow()) resizeRoom()
        },
        underDrawn,
        handlePillsLayout: (event: LayoutChangeEvent | undefined) => {
          if (event == null) {
            // The next band's layout has not come: its pills are as tall.
            if (pillsLaid.current >= 0) bandLaid.value = pillsLaid.current
            pillsLaid.current = -1
          } else pillsLaid.current = event.nativeEvent.layout.height
          pillsHeight.value = pillsLaid.current
        },
        ease: easeContent
      },
      content: {
        ref: contentRef,
        handleLayout: (event: LayoutChangeEvent) => {
          const { y: top, height } = event.nativeEvent.layout
          measured.current.content = { y: top, height }
          measured.current.contentTab = latest.current.tab
          // A box easing its height, in it or above it, lays the content
          // out on every frame: the page only keeps up, and is sized once
          // the ease is over.
          if (easingNow()) {
            followGrowth()
            return
          }
          tryAnchor()
          resizeRoom()
        },
        ease: easeContent,
        show
      },
      nextRow: {
        handleLayout: (event: LayoutChangeEvent) => {
          measured.current.rowY = event.nativeEvent.layout.y
          if (easingNow()) followGrowth()
          else if (!reanchor()) tryAnchor()
        }
      },
      rowSection: {
        handleLayout: (event: LayoutChangeEvent) => {
          measured.current.sectionY = event.nativeEvent.layout.y
          if (easingNow()) followGrowth()
          else if (!reanchor()) tryAnchor()
        }
      },
      pillsShift,
      spacer: {
        style: { height: space },
        handleLayout: (event: LayoutChangeEvent) => {
          const grow = growing.current
          if (
            grow != null &&
            Math.abs(event.nativeEvent.layout.height - grow.room) < 1
          ) {
            grow.jump()
          }
        }
      },
      select,
      scrollToEnd,
      tellPosition
    }),
    [
      cardRef,
      bandLaid,
      cardStyle,
      easeContent,
      easingNow,
      followGrowth,
      floorStyle,
      glassKey,
      glassStyle,
      keyboardRoom,
      onScroll,
      pillStyle,
      pillsHeight,
      pillsShift,
      pinAt,
      reanchor,
      resizeRoom,
      scrollRef,
      scrollToEnd,
      select,
      setTop,
      show,
      space,
      tellPosition,
      tryAnchor,
      underDrawn
    ]
  )
}
