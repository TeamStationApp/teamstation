import React, { useCallback, useReducer, useRef, useState } from 'react'
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  PixelRatio,
  Platform,
  ScrollView,
  useWindowDimensions,
  View
} from 'react-native'

import { StateCrossFade } from '../components/StateCrossFade'

/** Four of the app font's widest digit, in ems. */
const FOUR_DIGITS_EM = 2.57
/** The largest text size a phone sets outside its accessibility sizes. */
const LARGEST_TEXT = 1.35

/**
 * The width four digits take at `fontSize`, for a tryout-number column: as
 * the phone's text size draws them, up to its largest standard one. A larger
 * accessibility size keeps the row's name its room instead.
 */
export function fourDigitsWidth(fontSize: number): number {
  const scale = Math.min(Math.max(PixelRatio.getFontScale(), 1), LARGEST_TEXT)
  return Math.ceil(FOUR_DIGITS_EM * fontSize * scale)
}

/**
 * The table keeps its place through a sort. The rows change places while
 * they are unseen, and a browser would scroll after the one it was anchored
 * to.
 */
function holdPlace(node: React.ComponentRef<typeof ScrollView> | null): void {
  if (node == null || Platform.OS !== 'web') return
  const element = node as unknown as { style: { overflowAnchor: string } }
  element.style.overflowAnchor = 'none'
}

/** Rows are drawn and dropped this many at a time as the table scrolls. */
const BLOCK = 10
/** The least height a screen is taken to have, as one not yet measured has none. */
const LEAST_SCREEN = 480

/** The rows drawn, from `from` up to `to`, and the room of those that are not. */
export interface TableWindow {
  from: number
  to: number
  above: number
  below: number
}

/**
 * Of `count` rows of one height in a table scrolled by `offset`, those on the
 * screen and a screen's worth above and below, in whole blocks. An `offset`
 * past the end counts as the end: a table that got shorter moves its scroller
 * without always saying so.
 */
export function tableWindow(
  count: number,
  height: number,
  offset: number,
  screen: number
): TableWindow {
  const at = Math.max(0, Math.min(offset, count * height - screen))
  const from = Math.floor(Math.max(0, at - screen) / height / BLOCK) * BLOCK
  const to = Math.min(
    count,
    Math.ceil((at + 2 * screen) / height / BLOCK) * BLOCK
  )
  return { from, to, above: from * height, below: (count - to) * height }
}

/**
 * Which rows a long table draws: it draws again only once a scroll needs
 * rows it has not drawn. Both of its halves take the same rows and the same
 * room above and below them, so they stay in line.
 */
export function useTableWindow(
  count: number,
  height: number
): TableWindow & {
  handleScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
} {
  const screen = Math.max(useWindowDimensions().height, LEAST_SCREEN)
  const offset = useRef(0)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const drawn = tableWindow(count, height, offset.current, screen)
  const latest = useRef({ count, height, screen, from: 0, to: 0 })
  latest.current = { count, height, screen, from: drawn.from, to: drawn.to }
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
      offset.current = event.nativeEvent.contentOffset.y
      const now = latest.current
      const next = tableWindow(
        now.count,
        now.height,
        offset.current,
        now.screen
      )
      if (next.from !== now.from || next.to !== now.to) redraw()
    },
    []
  )
  return { ...drawn, handleScroll }
}

interface Props {
  fixedHeading: React.ReactNode
  headings: React.ReactNode
  fixedRows: React.ReactNode
  rows: React.ReactNode
  /**
   * What the table shows, as one key: when set, each of its four parts
   * cross-fades when it changes, inside the scrollers, which stay mounted
   * and keep the user's place. With none, nothing fades, not even at first.
   */
  bodyKey?: string
  /** The headings' own key, where they stay through some of its changes. */
  headingsKey?: string
  /** The rows' scrolling, for `useTableWindow`. */
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onScrollBeginDrag?: () => void
  children?: React.ReactNode
}

/** The label column stays in place as the data columns pan. Both halves
 * share one vertical scroller so partially visible rows always line up. */
export function AssessmentTable({
  fixedHeading,
  headings,
  fixedRows,
  rows,
  bodyKey,
  headingsKey = bodyKey,
  onScroll,
  onScrollBeginDrag,
  children
}: Props): React.ReactElement {
  const heading = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const data = useRef<React.ComponentRef<typeof ScrollView>>(null)
  /** How far the data columns are panned, for the headings to follow. */
  const panned = useRef(0)
  /** The data scroller's width, to clamp the pan to its new content. */
  const viewport = useRef(0)
  /** The headings' width: wider than the data's by any vertical scroll bar. */
  const headingsWidth = useRef(0)
  /**
   * Room after the headings for what the data's scroll bar takes, so the
   * headings can pan as far as the data does.
   */
  const [gutter, setGutter] = useState(0)
  const measure = (): void => {
    if (viewport.current === 0 || headingsWidth.current === 0) return
    setGutter(Math.max(0, headingsWidth.current - viewport.current))
  }
  /**
   * A browser pans the headings itself to show one the keyboard moves to:
   * the data follows. Headings that stop short of the data, being narrower
   * for a moment, are not such a pan. A phone never pans them, and there an
   * event that comes late would stop the data's own scrolling.
   */
  const handleHeadingScroll = ({
    nativeEvent: { contentOffset, contentSize, layoutMeasurement }
  }: NativeSyntheticEvent<NativeScrollEvent>): void => {
    if (Platform.OS !== 'web') return
    const { x } = contentOffset
    const end = contentSize.width - layoutMeasurement.width
    if (Math.abs(x - panned.current) < 1) return
    if (x < panned.current && x >= end - 1) return
    panned.current = x
    data.current?.scrollTo({ x, animated: false })
  }
  /**
   * One part of the table, faded out and in by `bodyKey` when it is set:
   * out first, so a narrower or shorter table clamps its scrollers' offsets
   * while none of it shows.
   */
  const part = (node: React.ReactNode, key = bodyKey): React.ReactNode =>
    key == null ? (
      node
    ) : (
      <StateCrossFade id={key} sequential>
        {node}
      </StateCrossFade>
    )
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row' }}>
        {part(fixedHeading, headingsKey)}
        <ScrollView
          testID="assessment-column-headings"
          ref={heading}
          horizontal
          scrollEnabled={false}
          showsHorizontalScrollIndicator={false}
          onScroll={handleHeadingScroll}
          scrollEventThrottle={16}
          onLayout={e => {
            headingsWidth.current = e.nativeEvent.layout.width
            measure()
          }}
          contentContainerStyle={{ paddingRight: gutter }}
        >
          {part(headings, headingsKey)}
        </ScrollView>
      </View>
      <ScrollView
        ref={holdPlace}
        testID="assessment-table-scroller"
        keyboardShouldPersistTaps="handled"
        onScrollBeginDrag={onScrollBeginDrag}
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={{ flex: 1 }}
      >
        <View style={{ flexDirection: 'row' }}>
          <View>{part(fixedRows)}</View>
          <ScrollView
            ref={data}
            testID="assessment-column-data"
            horizontal
            keyboardShouldPersistTaps="handled"
            directionalLockEnabled
            scrollEventThrottle={16}
            onLayout={e => {
              viewport.current = e.nativeEvent.layout.width
              measure()
            }}
            onScroll={e => {
              panned.current = e.nativeEvent.contentOffset.x
              heading.current?.scrollTo({
                x: panned.current,
                animated: false
              })
            }}
            onContentSizeChange={width => {
              // Narrower data clamps its own pan: the headings follow it.
              panned.current = Math.max(
                0,
                Math.min(panned.current, width - viewport.current)
              )
              heading.current?.scrollTo({
                x: panned.current,
                animated: false
              })
            }}
          >
            <View>{part(rows)}</View>
          </ScrollView>
        </View>
        {children}
      </ScrollView>
    </View>
  )
}
