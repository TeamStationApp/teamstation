import {
  type RefObject,
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState
} from 'react'
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  useWindowDimensions
} from 'react-native'

/** Rows are drawn and dropped this many at a time as the page scrolls. */
const BLOCK = 10
/**
 * How many screens' worth of rows stand ready above the screen, and below: a
 * hard flick passes one before the rows after it are drawn.
 */
const SPARE = 2
/** The least height a screen is taken to have, as one not yet measured has none. */
const LEAST_SCREEN = 480

/** The heights a list's rows were laid out at. */
export class RowHeights {
  private readonly rows: Map<string, number>
  /**
   * The heights of the first block of rows with a line under their name, and
   * of those without. Those not laid out yet are taken to have the commonest
   * of them, and it stays: a taller row, as one whose name wraps, neither
   * stands for the others nor moves and draws again every blank one.
   */
  private readonly kinds: Map<boolean, number[]>
  private readonly guesses: Map<boolean, number>
  /** How many times a row came out at another height than `of` gave for it. */
  changes = 0

  /** Starts from the heights of `like`, a list this one takes the place of. */
  constructor(
    private readonly fallback: number,
    like?: RowHeights
  ) {
    this.rows = new Map(like?.rows)
    this.kinds = new Map(
      [...(like?.kinds ?? [])].map(([lined, seen]) => [lined, [...seen]])
    )
    this.guesses = new Map(like?.guesses)
  }

  set(id: string, lined: boolean, height: number): void {
    if (height === 0) return
    if (height !== this.of(id, lined)) this.changes++
    const known = this.rows.has(id)
    this.rows.set(id, height)
    const seen = this.kinds.get(lined) ?? []
    if (known || seen.length === BLOCK) return
    seen.push(height)
    this.kinds.set(lined, seen)
    this.guesses.set(lined, commonest(seen))
  }

  of(id: string, lined: boolean): number {
    return this.rows.get(id) ?? this.guesses.get(lined) ?? this.fallback
  }
}

/** The height most of `heights` have; the least of those that tie. */
function commonest(heights: readonly number[]): number {
  const times = (height: number): number =>
    heights.filter(other => other === height).length
  return heights.reduce((best, height) => {
    const more = times(height) - times(best)
    return more > 0 || (more === 0 && height < best) ? height : best
  })
}

/** The rows drawn: from `from`, up to but not including `to`. */
export interface RowRange {
  from: number
  to: number
}

/** Where each row begins, and last where the list ends. */
export function rowTops(heights: readonly number[]): number[] {
  const tops = [0]
  for (const height of heights) tops.push(tops[tops.length - 1] + height)
  return tops
}

/** The first of `tops` that `passes`, which every later one does too. */
function firstTop(
  tops: readonly number[],
  passes: (top: number) => boolean
): number {
  let low = 0
  let high = tops.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (passes(tops[middle])) high = middle
    else low = middle + 1
  }
  return low
}

/** The rows any part of which is between two heights of their list. */
export function rowsBetween(
  tops: readonly number[],
  above: number,
  below: number
): RowRange {
  // A row ends where the one after it begins.
  const from = Math.max(0, firstTop(tops, top => top > above) - 1)
  const to = Math.min(
    tops.length - 1,
    firstTop(tops, top => top >= below)
  )
  return { from, to: Math.max(from, to) }
}

/**
 * The rows a page scrolled by `offset` draws: those on the screen, and
 * `SPARE` screens' worth above and below, in whole blocks. An `offset` past
 * the end counts as the end: a list that got shorter moves the page up without
 * always saying so. A scroll asks this for every event, so it looks the rows up
 * in their `tops` and does not add their heights again.
 */
export function rowsNear(
  tops: readonly number[],
  offset: number,
  screen: number
): RowRange {
  const count = tops.length - 1
  const at = Math.max(0, Math.min(offset, tops[count] - screen))
  const { from, to } = rowsBetween(
    tops,
    at - SPARE * screen,
    at + (1 + SPARE) * screen
  )
  return {
    from: Math.floor(from / BLOCK) * BLOCK,
    to: Math.ceil(to / BLOCK) * BLOCK
  }
}

/**
 * Which rows of `list` a page draws, worked out afresh on every render, since
 * people, heights and the window change between them; and what a scroll calls,
 * which asks for a render only once the rows it needs are not those drawn.
 */
export function useRowsNear(
  list: readonly number[],
  heights: RowHeights,
  offsetOf: () => number
): { near: RowRange; tops: readonly number[]; scrolled: () => void } {
  const screen = Math.max(useWindowDimensions().height, LEAST_SCREEN)
  const tops = rowTops(list)
  const near = rowsNear(tops, offsetOf(), screen)
  const { changes } = heights
  const drawn = useRef({ tops, screen, near, changes, offsetOf })
  drawn.current = { tops, screen, near, changes, offsetOf }
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const scrolled = useCallback((): void => {
    const was = drawn.current
    const next = rowsNear(was.tops, was.offsetOf(), was.screen)
    if (
      next.from !== was.near.from ||
      next.to !== was.near.to ||
      // The blanks stand at heights since found to be others.
      was.changes !== heights.changes
    )
      redraw()
  }, [heights])
  return { near, tops, scrolled }
}

/** Where a page stands over one of its blocks. */
export interface PagePlace {
  /** How far the block's top is above the page's. */
  past: () => number
  /** Calls `scrolled` at each scroll; returns the way to stop. */
  watch: (scrolled: () => void) => () => void
}

/** A view of the web page, or the scroller around one. */
interface WebView {
  getScrollableNode?: () => HTMLElement | null
  getBoundingClientRect?: () => DOMRect
}

/**
 * Tells a long list inside a page's scroller where the page stands over it.
 * `handleScroll` goes on the scroller, `handleLayout` on the block, which must be a
 * child of the scroller's own content. A browser says nothing when what is
 * above a block moves it, so there both are measured when they are asked for.
 */
export function usePagePlace(
  scroller: RefObject<unknown>,
  block: RefObject<unknown>
): {
  place: PagePlace
  handleScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  handleLayout: (event: LayoutChangeEvent) => void
} {
  const [held] = useState(() => {
    let offset = 0
    /** The scroller that said so: one mounted in its place stands at its top. */
    let scrolledBy: unknown
    let top = 0
    const watching = new Set<() => void>()
    return {
      place: {
        past: () => {
          if (Platform.OS !== 'web')
            return (scroller.current === scrolledBy ? offset : 0) - top
          const page = (scroller.current as WebView | null)
            ?.getScrollableNode?.()
            ?.getBoundingClientRect()
          const box = (
            block.current as WebView | null
          )?.getBoundingClientRect?.()
          return page == null || box == null ? 0 : page.top - box.top
        },
        watch: (scrolled: () => void) => {
          watching.add(scrolled)
          return () => {
            watching.delete(scrolled)
          }
        }
      },
      handleScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset = event.nativeEvent.contentOffset.y
        scrolledBy = scroller.current
        for (const scrolled of watching) scrolled()
      },
      handleLayout: (event: LayoutChangeEvent) => {
        top = event.nativeEvent.layout.y
        for (const scrolled of watching) scrolled()
      }
    }
  })
  return held
}

/** Calls `scrolled` as the page over `place` scrolls. */
export function useWatchedPlace(place: PagePlace, scrolled: () => void): void {
  useEffect(() => place.watch(scrolled), [place, scrolled])
}
