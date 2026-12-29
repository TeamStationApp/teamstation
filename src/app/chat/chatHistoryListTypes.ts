import type React from 'react'
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  StyleProp,
  View,
  ViewStyle
} from 'react-native'

type HostView = React.ComponentRef<typeof View>

/** What Legend List says about the rows it has laid out. */
export interface ChatHistoryState {
  positionByKey: (key: string) => number | undefined
  indexByKey: (key: string) => number | undefined
  sizes: Map<string, number>
  scroll: number
  scrollLength: number
  start: number
  end: number
  isAtEnd: boolean
}

/** The history's scroll operations, the same on every platform. */
export interface ChatHistoryHandle {
  /**
   * Restores or compensates the reader's place. A phone's list keeps the end
   * target it opened with through this scroll, and a data change can pull the
   * reader back to the end: a scroll that takes the reader away from the end
   * on purpose uses `scrollToJump`.
   */
  scrollTo: (options: { y: number; animated?: boolean }) => void
  /**
   * Places the reader at a jump's target: every scroll that takes the reader
   * away from the end on purpose. A phone's list also drops the end target it
   * opened with, so a later data change cannot pull the reader back to the end.
   * Settles when the scroll ends. A phone's list may hold the scroll's start
   * while it settles after a data change.
   */
  scrollToJump: (options: { y: number; animated?: boolean }) => Promise<void>
  scrollToEnd: (options?: { animated?: boolean }) => void
  /**
   * A row's measured height with the gap it carries, before the list's observer
   * may report it; 0 for one about to come, which the list would else give its
   * estimate.
   */
  reportRowHeight: (key: string, height: number) => void
  /** The scroll viewport's host view (the scroll element on the web). */
  getNativeScrollRef: () => HostView | null | undefined
  /** The scroll content's host view, for content-relative measurement. */
  getInnerViewRef: () => HostView | null | undefined
  getScrollableNode: () => unknown
  state: () => ChatHistoryState | undefined
}

type ScrollHandler = (event: NativeSyntheticEvent<NativeScrollEvent>) => void

export interface ChatHistoryListProps<T> {
  listRef: React.Ref<ChatHistoryHandle>
  testID: string
  data: readonly T[]
  keyOf: (item: T) => string
  renderItem: (item: T, index: number) => React.ReactElement
  /** Anything the rows read besides their item; mounted rows re-render on change. */
  extraData: unknown
  header: React.ReactElement | null
  footer: React.ReactElement | null
  /** Rows kept mounted while off screen: jump targets and selected sources. */
  alwaysRender?: string[]
  /** The latest rows first; a saved reader is restored by measurement. */
  initialScroll?: 'end'
  estimatedItemSize: number
  estimatedListSize: { width: number; height: number }
  drawDistance?: number
  style: StyleProp<ViewStyle>
  contentContainerStyle: StyleProp<ViewStyle>
  keyboardShouldPersistTaps: 'handled'
  /** iOS: a tap at the top of the screen takes it to its first row. */
  scrollsToTop?: boolean
  onTouchStart?: () => void
  onTouchEnd?: () => void
  onTouchCancel?: () => void
  onScroll: ScrollHandler
  onScrollBeginDrag: ScrollHandler
  onScrollEndDrag: ScrollHandler
  onMomentumScrollBegin: ScrollHandler
  onMomentumScrollEnd: ScrollHandler
  onLayout: (event: LayoutChangeEvent) => void
  onContentSizeChange: (width: number, height: number) => void
  /** Item positions were recalculated (a row above grew, data changed). */
  onPositions?: () => void
  /**
   * On the web: the rows on show, or below them, are taller by this, and it is
   * not painted yet.
   */
  onExtent?: (by: number) => void
  /** On the web: the rows have been placed anew, and it is not painted yet. */
  onPlaced?: () => void

  /** Native keyboard coordination from `useChatHistoryKeyboard`. */
  keyboard?: unknown
}

export interface ChatHistoryKeyboardOptions {
  /** Clearance below the last row with the keyboard closed, less the composer. */
  closedClearance: number
  attachmentHandoff?: boolean
  onKeyboardReturnSettled?: () => void
  /** How much of the keyboard's height the closed clearance already covers. */
  keyboardOffset: number
  /** Whether this conversation owns the keyboard (shown, no overlay scene). */
  active: boolean
}

export interface ChatHistoryKeyboard {
  holdKeyboardInset?: () => void
  /**
   * On a phone: the room a sent draft's composer gives up stays at the list's
   * end until the rows are in their places (`giveUpRoom`), and then goes
   * without moving them.
   */
  holdRoom?: () => void
  giveUpRoom?: () => void
  /**
   * On Android: keeps the list at its very end, frame by frame, as the composer
   * band moves it, until let go. Else the list answers each step of the band by
   * a scroll of its own, which it loses or overshoots.
   */
  holdAtEnd?: (list: React.ComponentRef<typeof View>) => void
  letGoOfEnd?: () => void

  composerRef: React.RefObject<React.ComponentRef<typeof View> | null>
  onComposerLayout: (event: LayoutChangeEvent) => void
  /** Spread into the list as its `keyboard` prop. */
  listProps: unknown
  /** The list itself pads its end for the composer and the keyboard. */
  managesEndInset: boolean
  /** The content's own end padding, given the clearance the overlays need. */
  endPadding: (contentBottom: number) => number
  scrollToEnd: (list: ChatHistoryHandle | null, animated: boolean) => void
}
