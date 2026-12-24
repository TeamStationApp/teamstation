import React, { useRef, useState } from 'react'
import { PixelRatio, Platform, ScrollView, View } from 'react-native'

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
  onScrollBeginDrag,
  children
}: Props): React.ReactElement {
  const heading = useRef<React.ComponentRef<typeof ScrollView>>(null)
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
   * One part of the table, faded out and in by `bodyKey` when it is set:
   * out first, so a narrower or shorter table clamps its scrollers' offsets
   * while none of it shows.
   */
  const part = (node: React.ReactNode): React.ReactNode =>
    bodyKey == null ? (
      node
    ) : (
      <StateCrossFade id={bodyKey} sequential>
        {node}
      </StateCrossFade>
    )
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row' }}>
        {part(fixedHeading)}
        <ScrollView
          testID="assessment-column-headings"
          ref={heading}
          horizontal
          scrollEnabled={false}
          showsHorizontalScrollIndicator={false}
          onLayout={e => {
            headingsWidth.current = e.nativeEvent.layout.width
            measure()
          }}
          contentContainerStyle={{ paddingRight: gutter }}
        >
          {part(headings)}
        </ScrollView>
      </View>
      <ScrollView
        ref={holdPlace}
        testID="assessment-table-scroller"
        keyboardShouldPersistTaps="handled"
        onScrollBeginDrag={onScrollBeginDrag}
        style={{ flex: 1 }}
      >
        <View style={{ flexDirection: 'row' }}>
          <View>{part(fixedRows)}</View>
          <ScrollView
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
