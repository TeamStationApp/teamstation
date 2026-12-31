import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { LayoutChangeEvent } from 'react-native'

import type { ShowView, ShrankContent } from './contentEase'
import { markPinned } from './pinnedGlass'
import {
  anchored,
  AT_REST,
  glassCarried,
  glassFloor,
  glassGrowth,
  type HeadState,
  inStep,
  type PinnedHead,
  type PinnedHeadOptions,
  rowAnchored,
  scrolled,
  spacerFor
} from './pinnedHead'
import { scrollerOf } from './scrollAnchoring'

export type { PinnedHead, PinnedHeadOptions }

/** A node the browser lays out; react-native-web hands one to every ref. */
type Node = HTMLElement | null

const NO_STYLE = {}

/** The longest a browser's own smooth scroll to a view (`show`) takes. */
const SHOW_MS = 1000

/**
 * How far below its place in the page a band is drawn: a move that fades it
 * from where it stood (`PillBand`'s `above`) draws it there at first, as its
 * card's new height has the head measured.
 */
function drawnBelow(node: Node): number {
  if (node == null) return 0
  // Its last number is the way down.
  const [, down] =
    /^matrix\(.*, (-?[\d.]+)\)$/.exec(getComputedStyle(node).transform) ?? []
  return down == null ? 0 : Number(down)
}

/** How long past a card's ease its last frame may still be to come. */
const EASE_SETTLE_MS = 32

/**
 * A scroll told this soon before the card is measured, no further than the
 * card changed and the same way, was the browser's own for that change, in one
 * that moves pages itself (`anchors`): elsewhere it was the reader's.
 */
const MOVED_MS = 50
/** How much further than the card changed the browser's own move can be. */
const MADE_UP = 8

/**
 * Whether the browser moves a page itself to keep the line being read where it
 * is, as what is above that line changes. Safari has no such style.
 */
const anchors = (page: HTMLElement): boolean =>
  getComputedStyle(page).getPropertyValue('overflow-anchor') === 'auto'
/** How far the page's end, told in whole px, can be from where it is. */
const ROUNDED = 2

/**
 * A card that scrolls away under the header and pills that stay pinned under
 * it, with a selected tab scrolled to where it should start without moving
 * either: the browser's half (`usePinnedHead.native.ts` is the phone's).
 *
 * **Sticky, written to the node.** The pills are `position: sticky` at the
 * header's edge, which the browser pins on its compositor thread with no
 * JavaScript — a transform set from a scroll event would trail the content by
 * a frame. The card is left in the flow until a tab is anchored, and is then
 * held still the same way. The `top` values change on scroll events, so they
 * go straight onto the nodes: a React render per event would lag.
 *
 * **Measured with sticky lifted.** A stuck element reports where it is stuck,
 * not where the page put it, so the measure clears both bands' positions,
 * reads every rectangle, and puts them back in the same task. The browser
 * paints nothing in between. `onLayout` is not used: the web renderer reports
 * positions against whichever ancestor it makes the offset parent (see
 * `useHandoff.ts`).
 */
export function usePinnedHead(options: PinnedHeadOptions): PinnedHead {
  const latest = useRef(options)
  latest.current = options
  /** Whether the page follows its end this moment, not at the last render. */
  const followingEnd = (): boolean =>
    latest.current.followsEnd?.() ?? latest.current.followEnd === true
  const { headerHeight } = options

  const state = useRef<HeadState>(AT_REST)
  /** The head as a tab was selected, until that tab has been anchored. */
  const pending = useRef<HeadState | undefined>(AT_REST)
  const pinAt = useRef(0)
  /** The pills that was read of. */
  const read = useRef<Node>(null)
  const card = useRef<Node>(null)
  const pills = useRef<Node>(null)
  /** The pills' own height, where something is pinned below them. */
  const pillsAlone = useRef<number | undefined>(undefined)
  const content = useRef<Node>(null)
  const row = useRef<Node>(null)
  /** The card's height, as last measured. */
  const tall = useRef<number | undefined>(undefined)
  /** That height to a fraction of a px, for what it has changed by since. */
  const exact = useRef(0)
  const spacer = useRef<Node>(null)
  /** The pane of the header's glass the pill band grows down over itself. */
  const glass = useRef<Node>(null)
  /** The band's page below that pane. */
  const floor = useRef<Node>(null)
  /** This screen's key in `pinnedGlass`. */
  const glassKey = useRef({}).current
  /** Whether the band carries the glass, as the last paint left it. */
  const grown = useRef(false)
  // Only the stack's top hands the header anything: a band pinned beneath a
  // pushed screen leaves that screen's header as it is, and has its own
  // back the moment Back makes it the top again, at the scroll it kept. The
  // pill band says which it is (`setTop`), so a push re-renders the band
  // and not the whole screen.
  const topRef = useRef(true)
  // Becoming the top or ceasing to be is a handback, which fades.
  const setTop = useCallback(
    (top: boolean): void => {
      topRef.current = top
      markPinned(glassKey, grown.current && top, true)
    },
    [glassKey]
  )
  useEffect(
    () => () => {
      markPinned(glassKey, false)
    },
    [glassKey]
  )
  const [, setGeneration] = useState(0)

  /** The anchor's reach into the tab: what the room after it is sized for. */
  const lastOffset = useRef<number | undefined>(undefined)
  /**
   * The page's end with no room kept after the content, as last measured:
   * when the tab is anchored, released, or resized. A scroll reads it rather
   * than measure the page again. Undefined until a tab has been anchored.
   */
  const contentEnd = useRef<number | undefined>(undefined)
  /**
   * A row anchor, held until somebody moves the page: the head it was
   * anchored from, and where it left the page. Rows above it that settle
   * their height after it lands would otherwise carry it away, and the room
   * kept for the page would leave empty space under the last row.
   */
  const rowHold = useRef<{ from: HeadState; at: number } | undefined>(undefined)
  const page = useRef<Node>(null)

  /**
   * The element that scrolls: the nearest one above the pills that does.
   * Found once and kept, since it is asked on every scroll event.
   */
  const scroller = useCallback((): Node => {
    const kept = page.current
    if (kept?.isConnected === true && kept.contains(pills.current)) return kept
    page.current = pills.current == null ? null : scrollerOf(pills.current)
    return page.current
  }, [])

  /** Puts each band where the head says it is. */
  const paint = useCallback((): void => {
    const head = state.current
    const header = latest.current.headerHeight
    if (pills.current != null) {
      // Read before any write: read after one, it would lay the page out
      // again on every scroll.
      const band = pills.current.offsetHeight
      pills.current.style.position = 'sticky'
      pills.current.style.top = `${
        inStep(head)
          ? header
          : header + pinAt.current - Math.min(head.collapse, pinAt.current)
      }px`
      const travel = pillsAlone.current ?? band
      const growth = glassGrowth(head, pinAt.current, travel)
      // Written only when they change: before the pane is near, never.
      const top = `${-(header + growth.reach)}px`
      const height = `${header + growth.progress * band}px`
      const below = `${glassFloor(growth, band)}px`
      if (glass.current != null && glass.current.style.top !== top) {
        glass.current.style.top = top
      }
      if (glass.current != null && glass.current.style.height !== height) {
        glass.current.style.height = height
      }
      if (floor.current != null && floor.current.style.top !== below) {
        floor.current.style.top = below
      }
      grown.current = glassCarried(head, pinAt.current, travel)
      markPinned(glassKey, grown.current && topRef.current)
    }
    if (card.current != null) {
      const held = !inStep(head)
      card.current.style.position = held ? 'sticky' : ''
      card.current.style.top = held ? `${header - head.collapse}px` : ''
    }
  }, [glassKey])

  /**
   * Every distance the anchor needs, read with sticky lifted. `light` is for
   * a resize of the content or the pills alone (a line below the pills or a
   * row of them growing, or what is pinned under them opening, frame by frame
   * as it eases), or of a card that eases: the pills' top moved by what the
   * card changed by and no more, so where they pin follows from it, nothing is
   * lifted, and the reads cost no layout of their own. Pills not read before
   * are read in full.
   */
  const measure = useCallback(
    (light = false) => {
      const page = scroller()
      if (light && pills.current != null && pills.current === read.current) {
        const pageTop = page?.getBoundingClientRect().top ?? 0
        const before = exact.current
        exact.current = card.current?.getBoundingClientRect().height ?? 0
        tall.current = card.current?.offsetHeight
        return {
          pinAt: pinAt.current + exact.current - before,
          // Neither the row nor the content is ever stuck.
          rowOffset:
            rowHold.current == null || row.current == null
              ? 0
              : row.current.getBoundingClientRect().top -
                (content.current?.getBoundingClientRect().top ?? 0),
          contentBottom:
            (content.current?.getBoundingClientRect().bottom ?? 0) -
            pageTop +
            (page?.scrollTop ?? 0),
          viewport: page?.clientHeight ?? 0
        }
      }
      const bands = [card.current, pills.current].filter(
        (node): node is HTMLElement => node != null
      )
      for (const node of bands) {
        node.style.position = ''
        node.style.top = ''
      }
      tall.current = card.current?.offsetHeight
      exact.current = card.current?.getBoundingClientRect().height ?? 0
      const column = pills.current?.parentElement
      const top = (node: Node): number => node?.getBoundingClientRect().top ?? 0
      const columnTop = top(column ?? null)
      const pageTop = page?.getBoundingClientRect().top ?? 0
      const scrollTop = page?.scrollTop ?? 0
      const measured = {
        pinAt: top(pills.current) - drawnBelow(pills.current) - columnTop,
        rowOffset:
          row.current == null ? 0 : top(row.current) - top(content.current),
        contentBottom:
          (content.current?.getBoundingClientRect().bottom ?? 0) -
          pageTop +
          scrollTop,
        viewport: page?.clientHeight ?? 0
      }
      read.current = pills.current
      paint()
      return measured
    },
    [paint, scroller]
  )

  /**
   * Scrolls the selected tab to where it starts, holding the head still.
   * `light`, the page is anchored already and only keeps to its row.
   */
  const anchor = useCallback(
    (light = false): void => {
      const from = pending.current
      const page = scroller()
      if (from == null || page == null) return
      const { pinAt: pin, rowOffset, contentBottom, viewport } = measure(light)
      pinAt.current = pin
      const bottom = contentBottom + latest.current.tail
      // A kept page's first time in is a spinner, with no rows to anchor on:
      // it stands at its top until they are drawn, and is anchored again then,
      // since drawing a long list can take the page's height away for a moment.
      const drawing = content.current == null
      const onRow = latest.current.anchorOnRow && !drawing
      const target = onRow
        ? rowAnchored(from, rowOffset, pin, bottom, viewport)
        : anchored(from, 0, pin)
      // A tab at its top keeps room to drag up until the pills pin; a row
      // anchor keeps none past where it lands.
      const reach = onRow ? target.y : pin
      lastOffset.current = reach - pin
      contentEnd.current = Math.max(reach, bottom - viewport)
      const space = spacerFor(reach, bottom, viewport)
      // Room for the jump first, then the jump, then only the room the tab
      // needs: shrinking before the jump could clamp the page and move the head.
      if (spacer.current != null) {
        const now = spacer.current.getBoundingClientRect().height
        spacer.current.style.height = `${Math.max(now, space)}px`
      }
      page.scrollTop = target.y
      if (spacer.current != null) spacer.current.style.height = `${space}px`
      const y = page.scrollTop
      const moved = Math.abs(y - state.current.y) >= 1
      rowHold.current = onRow ? { from, at: y } : undefined
      state.current = { y, collapse: Math.min(target.collapse, y) }
      pending.current = drawing ? from : undefined
      paint()
      if (!light || moved) latest.current.onScroll()
      const toEnd = endAfterAnchor.current
      if (!drawing && toEnd != null) {
        endAfterAnchor.current = undefined
        releaseRef.current(toEnd)
      }
    },
    [measure, paint, scroller]
  )

  const anchorRef = useRef(anchor)
  anchorRef.current = anchor

  /** A `scrollToEnd` asked for while a tab waited to be anchored. */
  const endAfterAnchor = useRef<boolean | undefined>(undefined)
  /**
   * The page's end with no room kept after the content, measured: for a
   * scroll before the tab has been anchored, when none is recorded.
   */
  const measuredEnd = useCallback((page: HTMLElement): number => {
    const contentBottom =
      (content.current?.getBoundingClientRect().bottom ?? 0) -
      page.getBoundingClientRect().top +
      page.scrollTop
    return Math.max(
      pinAt.current + (lastOffset.current ?? 0),
      contentBottom + latest.current.tail - page.clientHeight
    )
  }, [])

  /**
   * The page sent to its end with only the room the anchor needs after the
   * content: none kept for where the page was. The end is recorded as the
   * head's, so the browser pulling the page back as that room goes is not
   * taken for a shrink to undo. `within` leaves a page that is not past the
   * end where it is, or, moved up by the browser as what was above it went,
   * no further up than where the pills pin.
   */
  const release = useCallback(
    (animated: boolean, light = false, within = false): void => {
      const page = scroller()
      if (page == null || lastOffset.current == null) return
      const { pinAt: pin, contentBottom, viewport } = measure(light)
      pinAt.current = pin
      const bottom = contentBottom + latest.current.tail
      const reach = lastOffset.current + pin
      if (spacer.current != null)
        spacer.current.style.height = `${spacerFor(reach, bottom, viewport)}px`
      const end = Math.max(reach, bottom - viewport)
      pageEnd.current = end
      contentEnd.current = end
      rowHold.current = undefined
      // `scroll`, not `scrollTo`: react-native-web puts its own `scrollTo`
      // ({ x, y }) on a scroll view's node, which reads `top` as nothing.
      if (animated && typeof page.scroll === 'function') {
        // Wherever the page stands once the room is gone; the smooth scroll's
        // own events carry the head on from there.
        state.current = scrolled(state.current, Math.min(page.scrollTop, end))
        page.scroll({ top: end, behavior: 'smooth' })
      } else {
        const to = within
          ? Math.max(
              Math.min(page.scrollTop, end),
              Math.min(state.current.y, reach)
            )
          : end
        page.scrollTop = to
        state.current = scrolled(state.current, to)
      }
      paint()
      latest.current.onScroll()
      latest.current.onPosition?.({ y: state.current.y, end })
    },
    [measure, paint, scroller]
  )
  const releaseRef = useRef(release)
  releaseRef.current = release

  const scrollToEnd = useCallback((animated: boolean): void => {
    if (pending.current != null) {
      endAfterAnchor.current = animated
      return
    }
    releaseRef.current(animated)
  }, [])

  /** The page eases up to a view (`show`), its scrolls behind where it is. */
  const easingUp = useRef(false)
  const easedUp = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      clearTimeout(easedUp.current)
    },
    []
  )
  /**
   * A view of the content whose top has gone up under the pills comes back to
   * just below them. The room kept for where the page was holds it meanwhile.
   */
  const show = useCallback<ShowView>(
    (view, animated) => {
      const page = scroller()
      const within = content.current
      if (page == null || within == null || pending.current != null) return
      const offset =
        view.getBoundingClientRect().top - within.getBoundingClientRect().top
      const from = state.current
      const to = anchored(from, offset, pinAt.current)
      if (from.y <= to.y + 1) return
      rowHold.current = undefined
      if (animated && typeof page.scroll === 'function') {
        easingUp.current = true
        clearTimeout(easedUp.current)
        easedUp.current = setTimeout(() => {
          easingUp.current = false
        }, SHOW_MS)
        page.scroll({ top: to.y, behavior: 'smooth' })
        return
      }
      page.scrollTop = to.y
      state.current = to
      paint()
      latest.current.onScroll()
    },
    [paint, scroller]
  )

  const tellPosition = useCallback((): void => {
    const end = contentEnd.current
    if (end != null) latest.current.onPosition?.({ y: state.current.y, end })
  }, [])

  // After every commit: a tab selected (or the first load) is anchored as soon
  // as its content is on the page, before the browser paints it.
  useLayoutEffect(() => {
    if (pending.current != null && latest.current.ready) anchor()
  })

  // The pills stick from the start, and follow the header if it changes size.
  useLayoutEffect(() => {
    paint()
  }, [headerHeight, paint])

  // A card, pills or tab that change height after the tab was anchored — a
  // window resized until the team's name wraps, a font arriving late, rows of
  // pills that ease away — move where the pills pin, all but their own rows,
  // and how much room the tab needs. Both are read again then.
  //
  // A tab that shrinks where it is — a filter that leaves less to show —
  // under a page scrolled to its end has the page pulled back by the
  // browser, which would take the head down with it. The room is kept for
  // where the page is, too, and the page put back: the browser runs this
  // before the scroll its pull would send, which then finds nothing moved.
  //
  // `committing` when a commit is being laid out, before its frame.
  const remeasure = useCallback(
    (light = false, committing = false): void => {
      // The page a tab waited for has been drawn, in a commit of its own.
      if (pending.current != null && latest.current.ready) {
        anchorRef.current()
        return
      }
      if (pending.current != null || lastOffset.current == null) {
        // No room to size yet, but the band's glass is as tall as the band.
        paint()
        return
      }
      // Still held on its row (nobody has scrolled since it landed; a page the
      // browser pulled back is not somebody scrolling): anchor on it again.
      const hold = rowHold.current
      const page = scroller()
      if (hold != null && page != null) {
        pending.current = hold.from
        anchorRef.current(light)
        return
      }
      // Following its end: the page goes to the new end, with no room kept.
      if (followingEnd()) {
        releaseRef.current(false, light)
        return
      }
      if (latest.current.letsGo?.() === true) {
        releaseRef.current(false, light, true)
        return
      }
      // Read before the room after the content is sized again.
      const pulledTo = page == null ? 0 : page.scrollHeight - page.clientHeight
      const { pinAt: pin, contentBottom, viewport } = measure(light)
      const grew = pin - pinAt.current
      // The card changed out of sight above the page. The browser may not
      // have moved the page with it (Safari never does), so that the line
      // being read stays: then it is moved here.
      // What it did move the page by, the whole way or a part of it, counts.
      const { by, when } = moved.current
      const own =
        Date.now() - when < MOVED_MS &&
        by * grew > 0 &&
        Math.abs(by) <= Math.abs(grew) + MADE_UP &&
        page != null &&
        anchors(page)
      const short = own ? grew - by : grew
      // How far the page stands from where it was last told to be. While a
      // commit is laid out nobody scrolls, and that is the browser's too: a
      // commit laid out in several goes can have only one of them made up for.
      const off = page == null ? 0 : page.scrollTop - state.current.y
      const making = committing && Math.abs(off) <= Math.abs(grew) + MADE_UP
      const made =
        making && off * short > 0 && Math.abs(off) > Math.abs(short) - 1
      if (
        page != null &&
        Math.abs(grew) >= 1 &&
        Math.abs(short) >= 1 &&
        state.current.collapse >= pinAt.current &&
        (making ? !made : Math.abs(off) < 1)
      ) {
        page.scrollTop = state.current.y + short
        state.current = scrolled(state.current, page.scrollTop)
      }
      pinAt.current = pin
      // What is above the line being read shrank (the card, or a line of the
      // tab), and the browser moved the page up as far to keep that line
      // where it is: that is where the page is. A page pulled back stands at
      // its end.
      if (
        page != null &&
        page.scrollTop < state.current.y - 1 &&
        page.scrollTop < pulledTo - 1
      )
        state.current = scrolled(state.current, page.scrollTop)
      const at = state.current.y
      const bottom = contentBottom + latest.current.tail
      contentEnd.current = Math.max(lastOffset.current + pin, bottom - viewport)
      if (spacer.current != null) {
        spacer.current.style.height = `${Math.max(
          spacerFor(lastOffset.current + pin, bottom, viewport),
          spacerFor(at, bottom, viewport)
        )}px`
      }
      if (page != null && !easingUp.current && page.scrollTop < at - 1)
        page.scrollTop = at
      paint()
    },
    [measure, paint, scroller]
  )
  const remeasureRef = useRef(remeasure)
  remeasureRef.current = remeasure
  /**
   * The content has just got shorter at once. Left to the observer, a layout
   * in between pulls the page up to its new end, and though it is put back
   * unseen, its scroll has been heard: the tab bar opens for a moment. More
   * room than it can need goes in before anything is read, then the right
   * amount.
   */
  const shrank = useCallback<ShrankContent>(by => {
    const node = spacer.current
    if (node == null || pending.current != null) return
    const now = parseFloat(node.style.height)
    node.style.height = `${(Number.isNaN(now) ? 0 : now) + by}px`
    remeasureRef.current(true)
  }, [])
  /** When the last ease told by the card ends, and the timer for it. */
  const easingUntil = useRef(0)
  const easeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      if (easeTimer.current != null) clearTimeout(easeTimer.current)
    },
    []
  )
  /**
   * A box in the card starts to ease its height over `ms`. Until it is done
   * each frame only takes the pills as far as the card has changed, with
   * nothing lifted; the page is then measured once, in full. No ease holds a
   * browser's head longer.
   */
  const easeCard = useCallback((_change: number, ms: number): undefined => {
    easingUntil.current = Math.max(easingUntil.current, Date.now() + ms)
    if (easeTimer.current != null) return
    const settle = (): void => {
      const left = easingUntil.current - Date.now()
      if (left > 0) {
        easeTimer.current = setTimeout(settle, left + EASE_SETTLE_MS)
        return
      }
      easeTimer.current = undefined
      remeasureRef.current()
    }
    easeTimer.current = setTimeout(settle, ms + EASE_SETTLE_MS)
  }, [])
  // A card out of sight that a commit gave another height moves the page in
  // that commit, before anything reads where the page then stands.
  useLayoutEffect(() => {
    if (
      tall.current != null &&
      state.current.collapse >= pinAt.current &&
      card.current?.offsetHeight !== tall.current
    )
      remeasureRef.current(false, true)
  })
  // Content that goes at once can leave the page too short to scroll as far as
  // the pills pin, or at all: a browser whose scrollbar takes room then lays
  // the whole page out wider. The room is made in that commit, not once the
  // observer hears, so that nothing reads the wider page.
  useLayoutEffect(() => {
    const page = scroller()
    // Nothing to do before a tab is anchored, nor on a page not laid out.
    if (
      page == null ||
      page.scrollHeight === 0 ||
      pending.current != null ||
      lastOffset.current == null
    )
      return
    const reach = lastOffset.current + pinAt.current
    if (page.scrollHeight - page.clientHeight < reach - ROUNDED)
      remeasureRef.current(false, true)
  })
  // Let go of in the commit that takes the content away, not once the
  // browser has laid it out and pulled the page to its top.
  const letGo = useRef(false)
  useLayoutEffect(() => {
    const lets = latest.current.letsGo?.() === true
    if (lets && !letGo.current) remeasureRef.current()
    letGo.current = lets
  })
  // Made on the first commit that can use it, so the bands, the tab and the
  // page are watched from the start; a node that has left the page (each tab
  // is a new view) is let go of, so it is not kept alive by the watching.
  const observer = useRef<ResizeObserver | undefined>(undefined)
  const watched = useRef<Set<Element>>(new Set())
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    observer.current ??= new ResizeObserver(
      (entries: readonly ResizeObserverEntry[] | undefined) => {
        // Only the content or the pills resized (not the page or the window,
        // and the card above them only as it eases): the light read, with
        // nothing lifted.
        const resized = entries ?? []
        const eases = easeTimer.current != null
        const light =
          resized.length > 0 &&
          resized.every(
            ({ target }) =>
              target === content.current ||
              target === pills.current ||
              (eases && target === card.current)
          )
        remeasureRef.current(light)
      }
    )
    const watch = observer.current
    const now = new Set<Element>(
      [card.current, pills.current, content.current, scroller()].filter(
        (node): node is HTMLElement => node != null
      )
    )
    for (const node of watched.current) {
      if (!now.has(node)) watch.unobserve(node)
    }
    for (const node of now) {
      if (!watched.current.has(node)) watch.observe(node)
    }
    watched.current = now
  })
  useEffect(
    () => () => {
      observer.current?.disconnect()
      observer.current = undefined
      watched.current = new Set()
    },
    []
  )

  /** How far the last scroll moved the page, and when it was told. */
  const moved = useRef({ by: 0, when: 0 })
  /** Where the page could scroll to at the last scroll: its end. */
  const pageEnd = useRef<number | undefined>(undefined)
  const onScroll = useCallback((): void => {
    const page = scroller()
    const y = page?.scrollTop ?? 0
    const end = page == null ? undefined : page.scrollHeight - page.clientHeight
    const shrank =
      end != null && pageEnd.current != null && end < pageEnd.current - 1
    pageEnd.current = end
    // Pulled back to the new end of a tab that shrank where it is: not a
    // scroll anybody made. The room grows by what the tab lost and the page
    // goes back, the head where it was. (The end moved, which a bounce at
    // the end never does.)
    const at = state.current.y
    if (
      page != null &&
      end != null &&
      shrank &&
      pending.current == null &&
      y < at - 1 &&
      y >= end - 1
    ) {
      // Held on its row: anchor on the row again rather than keep the page
      // where it was with room under the last row.
      const hold = rowHold.current
      if (hold != null) {
        pending.current = hold.from
        anchorRef.current()
        pageEnd.current = page.scrollHeight - page.clientHeight
        return
      }
      // Following its end: left at the new end, with no room under it.
      if (followingEnd()) {
        releaseRef.current(false)
        return
      }
      if (latest.current.letsGo?.() === true) {
        releaseRef.current(false, false, true)
        return
      }
      if (spacer.current != null) {
        const now = spacer.current.getBoundingClientRect().height
        spacer.current.style.height = `${now + (at - y)}px`
      }
      page.scrollTop = at
      pageEnd.current = page.scrollHeight - page.clientHeight
      return
    }
    // Moved from where a row anchor left it: the page is somebody's now.
    if (
      rowHold.current != null &&
      pending.current == null &&
      Math.abs(y - rowHold.current.at) > 1
    )
      rowHold.current = undefined
    moved.current = { by: y - at, when: Date.now() }
    // While a tab is being anchored the head holds still: the page can move
    // under it as the new content lands, and must not take the head along.
    state.current =
      pending.current == null
        ? scrolled(state.current, y)
        : { ...state.current, y }
    paint()
    latest.current.onScroll()
    if (page != null && latest.current.onPosition != null)
      latest.current.onPosition({
        y,
        end: contentEnd.current ?? measuredEnd(page)
      })
  }, [measuredEnd, paint, scroller])

  const select = useCallback(
    (_tab: string): void => {
      pending.current = { ...state.current }
      rowHold.current = undefined
      endAfterAnchor.current = undefined
      // A new tab: where its page ends is not known until it is anchored.
      contentEnd.current = undefined
      // Room for wherever the page is now, whatever the new tab's height, so
      // the browser cannot clamp the page while the new content lands.
      const page = scroller()
      if (spacer.current != null && page != null) {
        spacer.current.style.height = `${state.current.y + page.clientHeight}px`
      }
      setGeneration(generation => generation + 1)
    },
    [scroller]
  )

  const cardRef = useCallback((node: unknown) => {
    card.current = node as Node
    const extra = latest.current.cardRef
    if (typeof extra === 'function') extra(node as never)
    else if (extra != null) {
      ;(extra as { current: unknown }).current = node
    }
  }, [])

  return useMemo(
    () => ({
      screen: { onScroll },
      cardBand: { ref: cardRef, style: NO_STYLE, ease: easeCard },
      pillBand: {
        ref: (node: unknown) => {
          pills.current = node as Node
        },
        style: NO_STYLE,
        glassKey,
        glassRef: (node: unknown) => {
          glass.current = node as Node
          paint()
        },
        floorRef: (node: unknown) => {
          floor.current = node as Node
          paint()
        },
        handlePillsLayout: (event: LayoutChangeEvent | undefined) => {
          pillsAlone.current = event?.nativeEvent.layout.height
          paint()
        },
        setTop
      },
      content: {
        ref: (node: unknown) => {
          content.current = node as Node
          // A page drawn late is committed without this screen: watched from
          // here, it is measured before it paints.
          const watch = observer.current
          if (content.current == null || watch == null) return
          if (watched.current.has(content.current)) return
          watch.observe(content.current)
          watched.current.add(content.current)
        },
        shrank,
        show
      },
      nextRow: {
        ref: (node: unknown) => {
          row.current = node as Node
        }
      },
      // The browser measures the row against the content itself.
      rowSection: {},
      spacer: {
        ref: (node: unknown) => {
          spacer.current = node as Node
        },
        style: NO_STYLE
      },
      select,
      scrollToEnd,
      tellPosition
    }),
    [
      cardRef,
      easeCard,
      glassKey,
      onScroll,
      paint,
      scrollToEnd,
      select,
      setTop,
      show,
      shrank,
      tellPosition
    ]
  )
}
