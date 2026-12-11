import type {
  LegendListRef,
  OnViewableItemsChangedInfo,
  ViewabilityConfig
} from '@legendapp/list/react-native'
import {
  type ComponentType,
  createElement,
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { useWindowDimensions } from 'react-native'

import { lastLineStart, type PagedListProps } from './pagedListProps'
import type { PageScrollSource } from './pageScroll'
import { usePageActive } from './TabPages'

/** Screens of rows from an end at which the next page is read. */
export const EDGE_SCREENS = 1.5

/**
 * Screens of rows from the top at which an older page is read: further than a
 * fling carries the page (15 to 17 rows on a Pixel 8, about three screens). A
 * page above the reader lands only at rest, so one read any later can still
 * be on its way when a fling from rest runs into the top, and the fling stops
 * there.
 */
export const START_SCREENS = 4

/** Moves smaller than this are rounding, not a row that shifted. */
const SHIFT_PX = 0.5

// The scroller is the screen's, and knows nothing of a row resizing. What
// anchoring it needs is the position keeper's.
const NO_POSITION_KEEPING = { size: false, data: false }

/**
 * The keys of a grid's last line, for its cells' gaps to read: a page that
 * lands or a row that leaves moves the last line, and only the gaps of the
 * cells it passes draw again, never the cells. By key, not place: Legend List
 * draws a cell again for a new item, not for a new place in the list.
 */
interface LastLine {
  keys: ReadonlySet<string>
  get: () => ReadonlySet<string>
  subscribe: (heard: () => void) => () => void
  /** Takes the last line's keys as committed, and tells the gaps if they moved. */
  take: (keys: ReadonlySet<string>) => void
}

function lastLineOf(keys: ReadonlySet<string>): LastLine {
  const listeners = new Set<() => void>()
  const line: LastLine = {
    keys,
    get: () => line.keys,
    subscribe: heard => {
      listeners.add(heard)
      return () => {
        listeners.delete(heard)
      }
    },
    take: next => {
      if (
        next.size === line.keys.size &&
        [...next].every(key => line.keys.has(key))
      )
        return
      line.keys = next
      for (const heard of listeners) heard()
    }
  }
  return line
}

/** A grid cell's gap below it, drawn while the cell is above the last line. */
function GridCellGap<T>(props: {
  line: LastLine
  keyOf: (item: T) => string
  gap: ComponentType<{ leadingItem: T }>
  item: T
}): React.ReactElement | null {
  const { line, keyOf, gap, item } = props
  const last = useSyncExternalStore(line.subscribe, line.get, line.get)
  return last.has(keyOf(item))
    ? null
    : createElement(gap, { leadingItem: item })
}

/** A row is on screen when at least half of it is. */
const VIEWABILITY: ViewabilityConfig = { itemVisiblePercentThreshold: 50 }

interface Tracked {
  key: string
  at: number
  stop: () => void
}

/**
 * Keeps the reader's first row where it is while rows above it change height
 * or arrive. Answers what to call when the list may have shifted with no word
 * from Legend List, and what stops it.
 *
 * Only at rest: a `scrollTo` stops a fling dead, and is written from an offset
 * that has already been left behind. While the page moves a row that shifts
 * is simply recorded again, since a reader in a fling has no place to hold.
 * Rows that land in that time are the exception: a page held for rest can
 * still be on its way when a finger comes down, and what it moved is put
 * right when the page next stops.
 *
 * `listenToPosition` covers rows settling, but it compares each row with
 * whatever stood at its index before: rows prepended to a list of even
 * height land on the positions the old ones held, and it says nothing. So
 * the keeper also reads its row's position itself, on a scroll and when the
 * rows change.
 */
function keepPosition<T>(
  list: LegendListRef,
  source: PageScrollSource,
  keyOf: (item: T) => string
): { check: () => void; stop: () => void } {
  let tracked: Tracked | undefined
  const firstRow = (): string | undefined => {
    const first = (list.getState().data as readonly T[])[0]
    return first == null ? undefined : keyOf(first)
  }
  let first = firstRow()
  /** Rows landed while the page moved, and what they have shifted it by. */
  let landed = false
  let owed = 0
  const correct = (at: number): void => {
    if (tracked == null) return
    const shift = at - tracked.at
    const head = firstRow()
    landed ||= head !== first
    first = head
    if (source.moving()) {
      tracked.at = at
      if (landed) owed += shift
      return
    }
    const total = shift + owed
    landed = false
    owed = 0
    if (Math.abs(total) <= SHIFT_PX) return
    tracked.at = at
    source.scrollBy(total)
  }
  const check = (): void => {
    if (tracked == null) return
    const at = list.getState().positionByKey(tracked.key)
    if (at != null) correct(at)
  }
  /** The first row at or below the viewport's top, from now on. */
  const track = (): void => {
    check()
    const state = list.getState()
    const data = state.data as readonly T[]
    let index = Math.max(0, state.start)
    while (
      index < data.length - 1 &&
      (state.positionAtIndex(index) ?? 0) < state.scroll
    )
      index++
    const item = data[index]
    if (item == null) return
    const key = keyOf(item)
    const at = state.positionAtIndex(index) ?? 0
    if (tracked?.key === key) {
      tracked.at = at
      return
    }
    tracked?.stop()
    tracked = { key, at, stop: state.listenToPosition(key, correct) }
  }
  const unsubscribe = source.subscribe(
    { onOffset: track, onRest: track },
    { active: true }
  )
  track()
  return {
    check,
    stop: () => {
      unsubscribe()
      tracked?.stop()
    }
  }
}

export interface PagedFollow<T> {
  /** The props both platforms hand Legend List alike. */
  legend: {
    ref: React.RefObject<LegendListRef | null>
    data: readonly T[]
    extraData: unknown
    numColumns: number | undefined
    estimatedItemSize: number
    keyExtractor: (item: T) => string
    renderItem: (row: { item: T; index: number }) => React.ReactElement | null
    alwaysRender: { top: number; keys: string[] | undefined }
    dataVersion: number
    ListHeaderComponent: PagedListProps<T>['header']
    ListFooterComponent: PagedListProps<T>['footer']
    ListEmptyComponent: PagedListProps<T>['empty']
    ItemSeparatorComponent: PagedListProps<T>['separator']
    maintainVisibleContentPosition: typeof NO_POSITION_KEEPING
    recycleItems: false
    onEndReached: (() => void) | undefined
    onStartReached: (() => void) | undefined
    onEndReachedThreshold: number
    onStartReachedThreshold: number
    viewabilityConfig: ViewabilityConfig | undefined
    onViewableItemsChanged:
      ((info: OnViewableItemsChangedInfo<T>) => void) | undefined
  }
}

/**
 * The rules a list keeps on either platform: what it may do on show and kept,
 * the position keeper, and reporting where its anchored row is.
 *
 * `listTop` reads the list's own top in its parent, and `topChanged` is a
 * value that changes when that may have.
 */
export function usePagedFollow<T>(
  props: PagedListProps<T>,
  source: PageScrollSource,
  listTop: () => number | undefined,
  topChanged?: unknown
): PagedFollow<T> {
  const {
    data,
    renderItem,
    extraData,
    numColumns,
    estimatedItemSize,
    alwaysRenderKeys,
    anchorKey,
    onEndReached,
    onViewableKeys
  } = props
  const active = usePageActive()
  const list = useRef<LegendListRef>(null)
  const latest = useRef(props)
  latest.current = props

  // Set only by the reader, since the app's own scrolls to an anchor look the
  // same as any other, and only for the time on show: a page returned to is
  // anchored again, which is the anchor's until somebody moves it.
  const [moved, setMoved] = useState(false)
  if (moved && !active) setMoved(false)
  const hasStart = props.onStartReached != null
  useEffect(() => {
    if (!active || !hasStart) return
    return source.subscribe(
      {
        onReaderMoved: () => {
          setMoved(true)
        }
      },
      { active }
    )
  }, [active, hasStart, source])

  const keeper = useRef<ReturnType<typeof keepPosition<T>>>(undefined)
  const keeping = active && moved && hasStart
  useEffect(() => {
    const current = list.current
    if (!keeping || current == null) return
    const running = keepPosition<T>(current, source, item =>
      latest.current.keyOf(item)
    )
    keeper.current = running
    return () => {
      running.stop()
      keeper.current = undefined
    }
  }, [keeping, source])
  useEffect(() => {
    keeper.current?.check()
  }, [data])

  // A list coming on show checks its own end: Legend List heard no
  // `onEndReached` while it was kept, and the reader may have arrived there.
  const wasActive = useRef(active)
  useEffect(() => {
    const returned = active && !wasActive.current
    wasActive.current = active
    if (!returned || latest.current.data.length === 0) return
    const state = list.current?.getState()
    if (state == null) return
    const left = state.contentLength - state.scroll - state.scrollLength
    if (left <= EDGE_SCREENS * state.scrollLength)
      latest.current.onEndReached?.()
  }, [active])

  // Passive, not layout: `usePinnedTabs` calls `select` in a layout effect of
  // the same commit, which clears the row's measurement, and this has to land
  // after it. Rows that settle are heard from Legend List; new rows, like the
  // keeper's, are read here, since it can say nothing for those.
  const reported = useRef<number | undefined>(undefined)
  const report = useRef<(force: boolean) => void>(() => undefined)
  report.current = force => {
    const { anchorKey: key, onAnchorPosition } = latest.current
    if (key == null || onAnchorPosition == null) return
    const position = list.current?.getState().positionByKey(key)
    const top = listTop()
    if (position == null || top == null) return
    const y = top + position
    if (!force && y === reported.current) return
    reported.current = y
    onAnchorPosition(y)
  }
  useEffect(() => {
    if (!active || anchorKey == null) return
    report.current(true)
    return list.current?.getState().listenToPosition(anchorKey, () => {
      report.current(false)
    })
  }, [active, anchorKey, topChanged])
  useEffect(() => {
    if (active) report.current(false)
  }, [active, data])

  // An older page lands only on a list on show, where the position keeper is
  // there to hold the reader's rows: one that lands on a kept list would
  // move them with nothing to put them back.
  const shown = useRef({ active, waiting: [] as Array<() => void> })
  shown.current.active = active
  useEffect(() => {
    if (!active) return
    for (const resolve of shown.current.waiting.splice(0)) resolve()
  }, [active])
  const reachedStart = useCallback(() => {
    latest.current.onStartReached?.(async () => {
      if (!shown.current.active)
        await new Promise<void>(resolve => {
          shown.current.waiting.push(resolve)
        })
      await source.atRest()
    })
  }, [source])

  // Legend List lays out a newly pinned row with its next pass; a new version
  // makes that pass now, before the row is measured.
  const pinned = useRef({ keys: '', version: 0 })
  const joined = (alwaysRenderKeys ?? []).join('\n')
  if (joined !== pinned.current.keys)
    pinned.current = { keys: joined, version: pinned.current.version + 1 }

  // The rows on screen, as Legend List last said, and none while kept: a
  // list off screen shows nobody anything, and on show again shows those.
  const viewable = useRef<string[]>([])
  const viewableChanged = useCallback(
    (info: OnViewableItemsChangedInfo<T>): void => {
      viewable.current = info.viewableItems.map(token => token.key)
      if (shown.current.active)
        latest.current.onViewableKeys?.([...viewable.current])
    },
    []
  )
  const watchesViews = onViewableKeys != null
  useEffect(() => {
    if (!watchesViews) return
    latest.current.onViewableKeys?.(active ? [...viewable.current] : [])
  }, [active, watchesViews])

  // Stable, or Legend List would work out its pinned rows on every render.
  const keyExtractor = useCallback((item: T) => latest.current.keyOf(item), [])
  // A grid (a wide window's) lays a line out as tall as its tallest cell, and
  // Legend List leaves the separator off its last `numColumns` items rather
  // than its last line, so a short last line would take the gap from cells
  // above it: there each cell above the last line keeps its gap below it,
  // and the last line ends the list. A phone's list is one column, and its
  // gap is between rows alone.
  const columns = numColumns ?? 1
  const gridGap = columns > 1 ? props.separator : undefined
  // Every cell is drawn the same way wherever the last line is, so a cell the
  // last line passes keeps its element and only its gap draws again. The
  // line is taken as each render commits; a cell drawn on the way reads the
  // line as it stood and draws again if that has moved.
  const lastKeys = (): ReadonlySet<string> =>
    new Set(data.slice(lastLineStart(data.length, columns)).map(keyExtractor))
  const lastLine = useRef<LastLine | null>(null)
  lastLine.current ??= lastLineOf(lastKeys())
  const line = lastLine.current
  useLayoutEffect(() => {
    line.take(lastKeys())
  })
  // A mounted row is drawn again only for a new item or `extraData`: a list
  // that turns into a grid, or back, draws its rows again with or without
  // their gaps.
  const drawWith = useMemo(
    () => ({ extraData, grid: gridGap != null }),
    [extraData, gridGap]
  )
  const window = useWindowDimensions()
  const screenOfRows = Math.ceil(window.height / estimatedItemSize) * columns

  return {
    legend: {
      ref: list,
      data,
      extraData: drawWith,
      numColumns,
      estimatedItemSize,
      keyExtractor,
      renderItem: ({ item, index }) => {
        const row = renderItem(item, index)
        return gridGap == null || row == null
          ? row
          : createElement(
              Fragment,
              null,
              row,
              createElement(GridCellGap<T>, {
                line,
                keyOf: keyExtractor,
                gap: gridGap,
                item
              })
            )
      },
      alwaysRender: { top: screenOfRows, keys: alwaysRenderKeys },
      dataVersion: pinned.current.version,
      ListHeaderComponent: props.header,
      ListFooterComponent: props.footer,
      ListEmptyComponent: props.empty,
      ItemSeparatorComponent: gridGap == null ? props.separator : undefined,
      maintainVisibleContentPosition: NO_POSITION_KEEPING,
      recycleItems: false,
      // An edge heard with nothing to act on it would latch Legend List's
      // gate, and the end it reported would not be reported again.
      onEndReached: active ? onEndReached : undefined,
      onStartReached: keeping ? reachedStart : undefined,
      onEndReachedThreshold: EDGE_SCREENS,
      onStartReachedThreshold: START_SCREENS,
      viewabilityConfig: watchesViews ? VIEWABILITY : undefined,
      onViewableItemsChanged: watchesViews ? viewableChanged : undefined
    }
  }
}
