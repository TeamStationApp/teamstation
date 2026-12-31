import {
  type RefObject,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  useWindowDimensions
} from 'react-native'
import {
  type AnimatedRef,
  useAnimatedReaction,
  useScrollOffset
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import {
  type PagePlace,
  RowHeights,
  type RowRange,
  rowsBetween,
  rowsNear,
  rowTops,
  usePagePlace
} from '../components/rowWindow'
import type { ScreenProps } from '../components/Screen'

/** The least height a screen is taken to have, as one not yet measured has none. */
const LEAST_SCREEN = 480

/** What of a week is drawn: its rows from `from`, up to but not including `to`. */
export interface WeekPart extends RowRange {
  /** How high the blank in the place of the rows above them is. */
  above: number
  /** The same of the rows below them. */
  below: number
}

/** A week of the calendar, by its Monday, and what it holds, by its mark. */
interface Week {
  monday: string
  mark: string
  rows: readonly unknown[]
}

const NOTHING: WeekPart = { from: 0, to: 0, above: 0, below: 0 }

/**
 * What a calendar draws of its rows until `fill`: one screen of them from the
 * `top`, as its page is turned to, or those in `sight`, as it takes another's
 * place on a page that may be scrolled down.
 */
export type Brief = 'top' | 'sight'

const partKey = (monday: string, mark: string): string => `${monday} ${mark}`

/**
 * Which rows of a calendar's weeks are drawn: those near the screen, worked
 * out over the heads and rows of all its weeks. It is no state of React's, so
 * a scroll draws again only the weeks whose own part of it changes, and never
 * what eases their heights: a `Reveal` takes a height that changed without a
 * render of its own as it is.
 */
export class CalendarRows {
  private readonly heights: RowHeights
  private readonly hearers = new Set<() => void>()
  private weeks: readonly Week[] = []
  private parts = new Map<string, WeekPart>()
  private tops: readonly number[] = [0]
  private near: RowRange = { from: 0, to: 0 }
  private changes = 0
  private screen = LEAST_SCREEN
  private waiting = false
  /** How far past its top the page stood, until it has a place of its own. */
  private stood: number | undefined
  /**
   * Once filled in, the first row it had drawn and where the page stood: the
   * rows above wait until the page moves up. Drawn while it stands still, each
   * that is not as high as its blank would move the rows in sight.
   */
  private held: { from: number; past: number } | undefined

  constructor(
    private readonly options: {
      /** A row's height until one has been laid out. */
      rowHeight: number
      /** Between a week's head and its rows, and between those. */
      gap: number
      /** Under a week. */
      weekGap: number
      place: PagePlace
    },
    private brief?: Brief,
    /** The calendar it takes the place of, whose rows are likely as high. */
    before?: CalendarRows
  ) {
    this.heights = new RowHeights(options.rowHeight, before?.heights)
    this.stood = before?.options.place.past()
  }

  readonly subscribe = (hearer: () => void): (() => void) => {
    this.hearers.add(hearer)
    return () => {
      this.hearers.delete(hearer)
    }
  }

  /** What is drawn of a week; undefined once it holds something else. */
  partOf(monday: string, mark: string): WeekPart | undefined {
    return this.parts.get(partKey(monday, mark))
  }

  /** The weeks there are, in the render that draws them: `tell` comes after. */
  show(weeks: readonly Week[], screen: number): void {
    const height = Math.max(screen, LEAST_SCREEN)
    if (weeks === this.weeks && height === this.screen) return
    this.weeks = weeks
    this.screen = height
    this.measure()
    this.divide(this.nearNow())
  }

  /** Has each week look at its part again. */
  readonly tell = (): void => {
    for (const hearer of [...this.hearers]) hearer()
  }

  /** The page has moved, or rows have been laid out. */
  readonly refresh = (): void => {
    this.stood = undefined
    const measured = this.heights.changes !== this.changes
    if (measured) this.measure()
    const { from, to } = this.nearNow()
    const { near } = this
    // Those in sight are there: to drop the few others would draw again too.
    const enough = this.brief === 'sight' && from >= near.from && to <= near.to
    if (!measured && (enough || (from === near.from && to === near.to))) return
    if (this.divide(enough ? near : { from, to })) this.tell()
  }

  /** The page has been scrolled. */
  readonly scrolled = (): void => {
    if (this.held != null && this.options.place.past() < this.held.past)
      this.held = undefined
    this.refresh()
  }

  /** Draws the rest of the rows near the screen. */
  fill(): void {
    if (this.brief === 'sight')
      this.held = { from: this.near.from, past: this.options.place.past() }
    this.brief = undefined
    this.refresh()
  }

  headLaidOut(monday: string, height: number): void {
    this.heights.set(monday, false, height)
    this.refreshSoon()
  }

  /** A row of a week. One that leaves, holding something else, says nothing. */
  rowLaidOut(monday: string, mark: string, row: number, height: number): void {
    if (this.partOf(monday, mark) == null) return
    this.heights.set(partKey(monday, String(row)), true, height)
    this.refreshSoon()
  }

  /** Once for all the rows a frame laid out. */
  private refreshSoon(): void {
    if (this.waiting || this.heights.changes === this.changes) return
    this.waiting = true
    const refresh = (): void => {
      this.waiting = false
      this.refresh()
    }
    // A browser tells of each row in a timer of its own, all set at once: one
    // set by the first of them comes after the last.
    if (Platform.OS === 'web') setTimeout(refresh, 0)
    else queueMicrotask(refresh)
  }

  private measure(): void {
    const { gap, weekGap } = this.options
    this.changes = this.heights.changes
    this.tops = rowTops(
      this.weeks.flatMap(({ monday, rows }) => [
        this.heights.of(monday, false) + gap + weekGap,
        ...rows.map(
          (_, row) => this.heights.of(partKey(monday, String(row)), true) + gap
        )
      ])
    )
  }

  private nearNow(): RowRange {
    const { tops, screen } = this
    if (this.brief === 'top') return rowsBetween(tops, 0, screen)
    const past = this.stood ?? this.options.place.past()
    const near = rowsNear(tops, past, screen)
    if (this.brief == null && this.held == null) return near
    // A phone's page says where it is each half a screen. One past the end of
    // these weeks moves up to it.
    const at = Math.min(past, Math.max(0, tops[tops.length - 1] - screen))
    const sight = rowsBetween(tops, at - screen / 2, at + screen * 1.5)
    if (this.held == null) return sight
    const from = Math.min(this.held.from, sight.from)
    return { from: Math.max(near.from, from), to: near.to }
  }

  /** Gives each week its part; whether any has another than it had. */
  private divide(near: RowRange): boolean {
    this.near = near
    const { gap } = this.options
    const was = this.parts
    this.parts = new Map()
    let changed = false
    let first = 0
    for (const { monday, mark, rows } of this.weeks) {
      // After its head.
      first++
      const count = rows.length
      const from = Math.min(Math.max(this.near.from - first, 0), count)
      const to = Math.min(Math.max(this.near.to - first, from), count)
      // A blank stands apart from the rows by the gap that they do.
      const blank = (start: number, end: number): number =>
        end > start
          ? this.tops[first + end] - this.tops[first + start] - gap
          : 0
      const part = { from, to, above: blank(0, from), below: blank(to, count) }
      const key = partKey(monday, mark)
      const before = was.get(key)
      const same =
        before?.from === from &&
        before.to === to &&
        before.above === part.above &&
        before.below === part.below
      this.parts.set(key, same ? before : part)
      changed ||= !same
      first += count
    }
    return changed
  }
}

/** What is drawn of a week, which draws again only as that changes. */
export function useWeekPart(
  rows: CalendarRows,
  monday: string,
  mark: string
): WeekPart {
  // One that leaves keeps what it drew last.
  const last = useRef(NOTHING)
  const read = useCallback(() => {
    last.current = rows.partOf(monday, mark) ?? last.current
    return last.current
  }, [rows, monday, mark])
  return useSyncExternalStore(rows.subscribe, read, read)
}

/** A view of a phone, or a scroller of one. */
interface Drawn {
  getInnerViewRef?: () => Drawn | null
  getBoundingClientRect?: () => { top: number }
}

/** How far `block` is below the top of what `scroller` scrolls, on a phone. */
function topIn(
  scroller: RefObject<unknown>,
  block: RefObject<unknown>
): number {
  const content = (scroller.current as Drawn | null)
    ?.getInnerViewRef?.()
    ?.getBoundingClientRect?.()
  const box = (block.current as Drawn | null)?.getBoundingClientRect?.()
  return content == null || box == null ? 0 : box.top - content.top
}

/** A pinned page as it scrolls, for the calendars in it. */
export interface FollowedPage {
  scroller: RefObject<unknown>
  /** How far a phone's page was scrolled when it last said so. */
  offset: RefObject<number>
  watch: PagePlace['watch']
}

/**
 * Follows a pinned page (`usePinnedTabs`), and answers what its `Screen` takes
 * for that. The web hears each scroll. The phones follow the page's own scroll
 * ref on the thread that draws it, and hear only once the page has moved half
 * a screen.
 */
export function useFollowedPage({
  onScroll,
  scrollRef
}: Pick<ScreenProps, 'onScroll' | 'scrollRef'>): {
  page: FollowedPage
} & Pick<ScreenProps, 'onScroll' | 'scrollRef'> {
  const own = useRef<never>(null)
  const followed = scrollRef as AnimatedRef<never> | undefined
  const scrolled = useScrollOffset(followed ?? null)
  const step = Math.max(useWindowDimensions().height, LEAST_SCREEN) / 2
  const offset = useRef(0)
  const [{ watch, tell }] = useState(() => {
    const watching = new Set<() => void>()
    return {
      watch: (hear: () => void) => {
        watching.add(hear)
        return () => {
          watching.delete(hear)
        }
      },
      tell: () => {
        for (const hear of [...watching]) hear()
      }
    }
  })
  const moved = useCallback(
    (to: number): void => {
      offset.current = to
      tell()
    },
    [tell]
  )
  useAnimatedReaction(
    () => Math.round(scrolled.value / step),
    (now, before) => {
      if (now !== before) scheduleOnRN(moved, scrolled.value)
    },
    [step, moved]
  )
  const page = useMemo<FollowedPage>(
    () => ({ scroller: followed ?? own, offset, watch }),
    [followed, watch]
  )
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
      tell()
      if (typeof onScroll === 'function') onScroll(event)
    },
    [tell, onScroll]
  )
  return followed != null
    ? { page, onScroll, scrollRef }
    : { page, onScroll: handleScroll, scrollRef: own }
}

/** Where a followed page stands over one of its blocks. */
export function useBlockPlace(
  { scroller, offset, watch }: FollowedPage,
  block: RefObject<unknown>
): PagePlace {
  const { past } = usePagePlace(scroller, block).place
  return useMemo(
    () => ({
      past:
        Platform.OS === 'web'
          ? past
          : () => offset.current - topIn(scroller, block),
      watch
    }),
    [past, scroller, offset, watch, block]
  )
}
