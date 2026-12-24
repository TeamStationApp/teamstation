import { LegendList, type LegendListRef } from '@legendapp/list/react-native'
import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef
} from 'react'
import { ScrollView, type ScrollViewProps } from 'react-native'

import type {
  ChatHistoryHandle,
  ChatHistoryKeyboard,
  ChatHistoryKeyboardOptions,
  ChatHistoryListProps
} from './chatHistoryListTypes'

export type { ChatHistoryHandle } from './chatHistoryListTypes'

type ScrollNode = HTMLElement & {
  getInnerViewNode?: () => unknown
  getContentNode?: () => unknown
  scrollTo: (options: { x?: number; y?: number; animated?: boolean }) => void
  scrollToEnd: (options?: { animated?: boolean }) => void
}

/**
 * The browser's history scrolls in React Native Web's own ScrollView, so the
 * page keeps its keyboard, wheel, focus and layout semantics, while Legend
 * List mounts only the rows near the visible band.
 */
function HistoryScrollView(
  props: React.ComponentProps<typeof ScrollView> & {
    ref?: React.Ref<unknown>
  }
): React.ReactElement {
  const { ref, ...rest } = props
  const attach = useCallback(
    (node: ScrollNode | null) => {
      // Legend List's scroll compensation looks for the content node.
      if (node != null) {
        node.getContentNode = () => node.getInnerViewNode?.()
        // Legend List compensates rows resizing above the reader; the
        // browser's own scroll anchoring would compensate them twice.
        node.style.overflowAnchor = 'none'
      }
      // Legend List combines its own refs into one callback.
      ;(ref as (node: ScrollNode | null) => void)(node)
    },
    [ref]
  )
  return <ScrollView {...rest} ref={attach as never} />
}

function scrollNodeTo(
  node: ScrollNode | undefined,
  options: { y: number; animated?: boolean }
): void {
  node?.scrollTo({ x: 0, y: options.y, animated: options.animated })
}

const HOLDS_ALL = { size: true, data: true }
const HOLDS_SIZES = { size: true, data: false }

/** Whether a new list only adds rows after those of the one before it. */
function onlyAppends<T>(
  before: readonly T[],
  next: readonly T[],
  keyOf: (item: T) => string
): boolean {
  const last = before.length - 1
  return (
    last >= 0 &&
    next.length > last &&
    keyOf(before[0]) === keyOf(next[0]) &&
    keyOf(before[last]) === keyOf(next[last])
  )
}

export function ChatHistoryList<T>(
  props: ChatHistoryListProps<T>
): React.ReactElement {
  const list = useRef<LegendListRef>(null)
  const rows = useRef({ data: props.data, moved: true })
  if (rows.current.data !== props.data)
    rows.current = {
      data: props.data,
      moved: !onlyAppends(rows.current.data, props.data, props.keyOf)
    }
  const rowsMoved = rows.current.moved
  const pinned = useRef({ keys: '', version: 0 })
  const pinnedVersion = (keys: string[] | undefined): number => {
    const joined = (keys ?? []).join('\n')
    if (joined !== pinned.current.keys)
      pinned.current = { keys: joined, version: pinned.current.version + 1 }
    return pinned.current.version
  }
  /**
   * How much longer than its rows their box is drawn: as the padding above
   * them shrinks, Legend List adds what it was to the box for 16 ms. The end
   * is not in there, where nothing shows under the newest message.
   */
  const pastTheRows = (): number => {
    const state = list.current?.getState()
    const last = data.current.length - 1
    if (state == null || last < 0) return 0
    // Read from the page: what the list says of it is drawn a moment later.
    const row = state.elementAtIndex(last) as unknown as HTMLElement | null
    const box = parseFloat(row?.parentElement?.style.height ?? '')
    const end = state.positionAtIndex(last) + state.sizeAtIndex(last)
    return Number.isFinite(box) && Number.isFinite(end) ? box - end : 0
  }
  const data = useRef(props.data)
  data.current = props.data
  const scroll = (): ScrollNode | undefined =>
    (list.current?.getNativeScrollRef() as ScrollNode | null) ?? undefined
  useImperativeHandle(
    props.listRef,
    (): ChatHistoryHandle => ({
      scrollTo: options => {
        scrollNodeTo(scroll(), options)
      },
      // The browser list keeps no end target, so a jump is a plain scroll.
      scrollToJump: async options => {
        scrollNodeTo(scroll(), options)
      },
      scrollToEnd: options => {
        const node = scroll()
        if (node == null) return
        const extra = pastTheRows()
        if (extra < 1) node.scrollToEnd(options)
        else
          scrollNodeTo(node, {
            y: node.scrollHeight - node.clientHeight - extra,
            animated: options?.animated
          })
      },
      reportRowHeight: (key, height) => {
        // React Native Web observes the row as the list does; whichever
        // reports first places the rows below it.
        list.current?.setItemSize(key, { width: 0, height })
      },
      getNativeScrollRef: () => scroll() as never,
      getInnerViewRef: () => scroll()?.getInnerViewNode?.() as never,
      getScrollableNode: () => scroll(),
      state: () => list.current?.getState()
    }),
    []
  )
  const positions = useRef(props.onPositions)
  positions.current = props.onPositions
  const placed = useRef(props.onPlaced)
  placed.current = props.onPlaced
  useEffect(() => {
    const state = list.current?.getState()
    if (state == null) return
    // The list draws the places in a microtask of its own.
    const drawn = (): void => {
      queueMicrotask(() => {
        queueMicrotask(() => placed.current?.())
      })
    }
    const unlisten = [
      state.listen('lastPositionUpdate', () => {
        positions.current?.()
        drawn()
      }),
      // It moves the offset by a change of its header's height, no row placed.
      state.listen('headerSize', drawn)
    ]
    return () => {
      for (const stop of unlisten) stop()
    }
  }, [])
  const extent = useRef(props.onExtent)
  extent.current = props.onExtent
  // What the rows on show, and those below them, have grown by since the list
  // last said its extent. For one that grows above the reader (an older row
  // measured for the first time) the list moves the offset itself.
  const grown = useRef(0)
  const onItemSizeChanged = useCallback(
    (change: { index: number; previous: number; size: number }) => {
      if (change.index >= (list.current?.getState().start ?? 0))
        grown.current += change.size - change.previous
    },
    []
  )

  useEffect(() => {
    return list.current?.getState().listen('totalSize', () => {
      const by = grown.current
      grown.current = 0
      // The list draws its new extent in a microtask of its own.
      if (by > 0)
        queueMicrotask(() => {
          queueMicrotask(() => extent.current?.(by))
        })
    })
  }, [])
  const {
    listRef: _listRef,
    renderItem,
    keyOf,
    alwaysRender,
    // The browser lays out and scrolls the first window in one frame, and the
    // reader's own restoration owns every programmatic position there.
    initialScroll: _initialScroll,
    header,
    footer,
    onPositions: _onPositions,
    onExtent: _onExtent,
    onPlaced: _onPlaced,
    keyboard: _keyboard,
    onLayout,
    onContentSizeChange,
    onScrollBeginDrag,
    onScrollEndDrag,
    onMomentumScrollBegin,
    onMomentumScrollEnd,
    onScroll,
    ...rest
  } = props
  // Legend List measures the browser viewport itself and passes no layout or
  // gesture callbacks to its scroll component; the reader still needs them.
  const callbacks = useRef({
    onScroll,
    onLayout,
    onContentSizeChange,
    onScrollBeginDrag,
    onScrollEndDrag,
    onMomentumScrollBegin,
    onMomentumScrollEnd
  })
  callbacks.current = {
    onScroll,
    onLayout,
    onContentSizeChange,
    onScrollBeginDrag,
    onScrollEndDrag,
    onMomentumScrollBegin,
    onMomentumScrollEnd
  }
  const renderScroll = useCallback(
    (scrollProps: object): React.ReactElement => (
      <HistoryScrollView
        {...(scrollProps as React.ComponentProps<typeof ScrollView>)}
        // Legend List asks its own scroll view for unthrottled events, which
        // React Native Web would instead deliver only at start and end.
        scrollEventThrottle={16}
        onScroll={event => {
          ;(scrollProps as ScrollViewProps).onScroll?.(event)
          // Every browser scroll reaches the reader, as it did before; the
          // list skips some (a scroll of empty content) for its own work.
          callbacks.current.onScroll(event)
        }}
        onLayout={event => {
          callbacks.current.onLayout(event)
        }}
        onContentSizeChange={(width, height) => {
          callbacks.current.onContentSizeChange(width, height)
        }}
        onScrollBeginDrag={event => {
          callbacks.current.onScrollBeginDrag(event)
        }}
        onScrollEndDrag={event => {
          callbacks.current.onScrollEndDrag(event)
        }}
        onMomentumScrollBegin={event => {
          callbacks.current.onMomentumScrollBegin(event)
        }}
        onMomentumScrollEnd={event => {
          callbacks.current.onMomentumScrollEnd(event)
        }}
      />
    ),
    []
  )
  const scrollComponent: object = { renderScrollComponent: renderScroll }
  return (
    <LegendList
      {...rest}
      ref={list}
      keyExtractor={(item: T) => keyOf(item)}
      renderItem={({ item, index }: { item: T; index: number }) =>
        renderItem(item, index)
      }
      alwaysRender={alwaysRender == null ? undefined : { keys: alwaysRender }}
      // Legend List lays out a newly pinned row with its next pass; a new
      // version makes that pass now, before the row is measured.
      dataVersion={pinnedVersion(alwaysRender)}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      // A browser shows a new page's rows at the old offset until the reader
      // is corrected; the list holds its first visible row in the same commit.
      // Only then: after a change it holds so, it places the rows below one
      // that resizes a frame late for a while.
      maintainVisibleContentPosition={rowsMoved ? HOLDS_ALL : HOLDS_SIZES}
      recycleItems={false}
      onItemSizeChanged={onItemSizeChanged}
      // Supported on the web, though its web typing omits it.
      {...scrollComponent}
    />
  )
}

/** Browser content keeps its whole end clearance as padding. */
const allEndPadding = (contentBottom: number): number => contentBottom

/** The browser has no software keyboard to coordinate with the list. */
export function useChatHistoryKeyboard(
  _options: ChatHistoryKeyboardOptions
): ChatHistoryKeyboard {
  return {
    composerRef: useRef(null),
    onComposerLayout: () => {},
    listProps: undefined,
    managesEndInset: false,
    endPadding: allEndPadding,
    scrollToEnd: (list, animated) => {
      list?.scrollToEnd({ animated })
    }
  }
}

/** The browser's keyboard needs no provider. */
export function ChatKeyboardProvider(props: {
  children: React.ReactNode
}): React.ReactElement {
  return <>{props.children}</>
}

/** The whole app, with the keyboard coordination its chat history uses. */
export function withChatKeyboard(app: React.ReactElement): React.ReactElement {
  return <ChatKeyboardProvider>{app}</ChatKeyboardProvider>
}
