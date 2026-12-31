import React, { useEffect, useRef, useState } from 'react'
import {
  ScrollView,
  type StyleProp,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import {
  COMPACT_COLUMN_GAP_REM,
  fittedColumnWidths,
  type StatColumn,
  statColumnWidths
} from '../screens/statColumns'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { afterDrawn } from './afterDrawn'
import { ChangingPart } from './ChangingPart'
import { EASE_OUT, type RowMotion } from './presenceMotion'
import { usePaneWidth } from './useBreakpoint'

/** Every stat table's row, the height of the team page's tables. */
export const STAT_ROW_REM = 2.125

/** A size that holds text, in any unit: larger with the reader's, never less. */
export function scaledSize(size: number, fontScale: number): number {
  return size * Math.max(1, fontScale)
}

/**
 * Names remain visible on both platforms while only the figures scroll.
 *
 * The names are a column of their own beside the horizontal scroll, not a
 * sticky cell inside it: React Native has no sticky position, so on the phone
 * a pinned name scrolled away with the numbers. Every row in both halves has
 * one fixed height, which is what keeps a name level with its figures.
 */
export function FrozenNameTable<T>({
  rows,
  columns,
  rowKey,
  name,
  heading = 'Team',
  total,
  nameWidth,
  rowHeight = STAT_ROW_REM,
  headBackground,
  nameBackground,
  rowLabel,
  compact = false,
  namesGrow = true,
  nameMaxWidth,
  columnWidth,
  eases = false,
  sideways,
  motion,
  later
}: {
  rows: T[]
  columns: Array<StatColumn<T>>
  /** A row's key; the index tells apart rows that may share an id. */
  rowKey: (row: T, index: number) => string | number
  name: (row: T, index: number) => React.ReactNode
  heading?: string
  /** Who or what a row is, for a screen reader, which reads figures alone. */
  rowLabel?: (row: T, index: number) => string
  /** A last row, under the others in both halves, its figures in bold. */
  total?: { row: T; name: React.ReactNode; label?: string }
  /** The names column's width in rem; by the pane's width otherwise. */
  nameWidth?: number
  /** Every row's height in rem. */
  rowHeight?: number
  /** The head row's colour, in both halves. */
  headBackground?: string
  /** Behind the names column's rows and its total; its head cell is the head's. */
  nameBackground?: string
  /**
   * The box score's look: smaller figures close together under a ruled head,
   * `nameWidth` the floor for the name's text, the row's padding beside it. A
   * table that fits does not scroll.
   */
  compact?: boolean
  /**
   * In a compact table, whether the names take whatever width is left, which
   * sets the figures against the right edge. Otherwise the column is as wide
   * as its longest name, and the table keeps to its left.
   */
  namesGrow?: boolean
  /** The most a column sized to its names may take, in rem. */
  nameMaxWidth?: number
  /** Every figure's width in rem, for columns that line up; measured otherwise. */
  columnWidth?: number
  /**
   * For a table that is read again while it shows: a figure that changes fades
   * out in its cell as the new one fades in.
   */
  eases?: boolean
  /**
   * How far across its figures are scrolled, in points, kept here by the
   * table: another given the same ref opens where this one stood. A table
   * given none opens at its first column.
   */
  sideways?: React.RefObject<number>
  /**
   * How its rows, its head's among them, come, go and move as rows join and
   * leave (`useRowMotion`). A table given none draws each change at once.
   */
  motion?: RowMotion
  /**
   * For a long table drawn anew: its rows from the one at `from` on are held
   * back until `drawn`. The table is as tall and its columns as wide without
   * them, so they come in where they belong and move nothing: from under one
   * view a half, in the colour of the `ground` the table stands on, which
   * fades and goes. They are rows like the first ones, which a change of the
   * rows keeps by their keys whichever side of `from` it takes them to.
   */
  later?: { from: number; drawn: boolean; ground: string }
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { fontScale } = useWindowDimensions()
  const width = usePaneWidth()
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null)
  /** Whether its figures have been laid out, and put where `sideways` says. */
  const placed = useRef(false)
  const measured = total == null ? rows : [...rows, total.row]
  const widths = compact
    ? fittedColumnWidths(columns, measured, 0.8125, fontScale)
    : statColumnWidths(columns, measured, 0.875, 0.6875, 0.05, fontScale)
  const size = (index: number): { width: number; paddingLeft?: number } => {
    if (columnWidth != null)
      return { width: theme.rem(scaledSize(columnWidth, fontScale)) }
    if (!compact) return { width: theme.rem(widths[index] + 0.65) }
    const gap = index === 0 ? 0 : COMPACT_COLUMN_GAP_REM
    return {
      width: theme.rem(widths[index] + gap),
      paddingLeft: theme.rem(gap)
    }
  }
  const height = { height: theme.rem(scaledSize(rowHeight, fontScale)) }
  const head = [
    height,
    compact && styles.headRule,
    { backgroundColor: headBackground ?? theme.containerBackgroundColor }
  ]
  const nameRow = compact ? styles.compactNameRow : styles.row
  const figureRow = compact ? styles.compactFigureRow : styles.row
  const headingStyle = compact ? styles.compactHeading : styles.heading
  const names =
    nameBackground == null ? null : { backgroundColor: nameBackground }
  const spoken = (
    row: T,
    column: StatColumn<T>,
    who: string | undefined
  ): string | undefined => {
    const said = column.accessibilityValue?.(row)
    return who == null
      ? said
      : [who, column.label, said ?? column.value(row)]
          .filter(part => part !== '')
          .join(', ')
  }
  const figures = (
    row: T,
    strong: boolean,
    who: string | undefined
  ): React.ReactElement[] =>
    columns.map((column, index) => {
      const value = column.value(row)
      const said = spoken(row, column, who)
      const figure = (sized: boolean): React.ReactElement => (
        <Text
          key={column.label}
          style={[
            compact ? styles.compactValue : styles.value,
            styles.cell,
            sized && size(index),
            (strong || column.strong === true) && styles.strong
          ]}
          numberOfLines={1}
          accessibilityLabel={said}
        >
          {value}
        </Text>
      )
      if (!eases) return figure(true)
      return (
        <ChangingPart
          key={column.label}
          id={value}
          atRest={figure(true)}
          style={[styles.easedCell, size(index)]}
        >
          {() => figure(false)}
        </ChangingPart>
      )
    })
  const first = later?.from ?? rows.length
  const held = later?.drawn === false
  // Whether they were held back as the table was first drawn, or never were.
  const [covers] = useState(held)
  // Both halves' covers fade by one value, so they are never apart.
  const cover = useSharedValue(1)
  useEffect(() => {
    if (!covers || held) return
    return afterDrawn(() => {
      cover.value = withTiming(0, {
        duration: 160,
        easing: EASE_OUT,
        reduceMotion: ReduceMotion.Never
      })
    })
  }, [cover, covers, held])
  /**
   * One half's rows, with room as tall for those held back, then the cover
   * they come in from under. Rows that join after that stand, as in any table.
   */
  const half = (
    draw: (row: T, index: number) => React.ReactElement
  ): React.ReactNode => (
    <>
      {(held ? rows.slice(0, first) : rows).map(draw)}
      {held && rows.length > first && (
        <View
          testID="later-rows"
          style={{ height: height.height * (rows.length - first) }}
        />
      )}
      {covers && later?.drawn === true && (
        <LaterCover
          opacity={cover}
          ground={later.ground}
          top={height.height * (first + 1)}
          height={height.height * Math.max(0, rows.length - first)}
        />
      )}
    </>
  )
  return (
    <View style={styles.table}>
      <View
        testID="frozen-names"
        style={
          compact
            ? {
                flexBasis: namesGrow
                  ? theme.rem((nameWidth ?? 6.5) + 0.75)
                  : undefined,
                flexGrow: namesGrow ? 1 : 0,
                flexShrink: 0,
                minWidth: theme.rem((nameWidth ?? 6.5) + 0.75),
                maxWidth:
                  nameMaxWidth == null ? undefined : theme.rem(nameMaxWidth)
              }
            : {
                width: theme.rem(nameWidth ?? (width < 600 ? 10 : 15)),
                flexShrink: 0
              }
        }
      >
        <Row motion={motion} style={[nameRow, ...head]}>
          <Text style={headingStyle}>{heading}</Text>
        </Row>
        {half((row, index) => (
          <Row
            key={rowKey(row, index)}
            motion={motion}
            style={[nameRow, height, names]}
          >
            {name(row, index)}
          </Row>
        ))}
        {total != null && (
          <Row
            motion={motion}
            style={[nameRow, height, styles.totalRow, names]}
          >
            {total.name}
          </Row>
        )}
      </View>
      <ScrollView
        ref={scroller}
        testID="frozen-figures"
        horizontal
        showsHorizontalScrollIndicator
        scrollEventThrottle={sideways == null ? undefined : 16}
        onScroll={
          sideways == null
            ? undefined
            : event => {
                sideways.current = event.nativeEvent.contentOffset.x
              }
        }
        onContentSizeChange={
          sideways == null
            ? undefined
            : () => {
                if (placed.current) return
                placed.current = true
                if (sideways.current > 0)
                  scroller.current?.scrollTo({
                    x: sideways.current,
                    animated: false
                  })
              }
        }
        style={compact ? styles.compactFigures : styles.figures}
      >
        <View>
          <Row motion={motion} style={[figureRow, ...head]}>
            {columns.map((column, index) => (
              <Text
                key={column.label}
                style={[headingStyle, styles.cell, size(index)]}
              >
                {column.label}
              </Text>
            ))}
          </Row>
          {half((row, index) => (
            <Row
              key={rowKey(row, index)}
              motion={motion}
              style={[figureRow, height]}
            >
              {figures(row, false, rowLabel?.(row, index))}
            </Row>
          ))}
          {total != null && (
            <Row motion={motion} style={[figureRow, height, styles.totalRow]}>
              {figures(total.row, true, total.label)}
            </Row>
          )}
        </View>
      </ScrollView>
    </View>
  )
}

/** Half a row: a plain view in a table that does not move its rows. */
function Row(props: {
  motion?: RowMotion
  style: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const { motion, style, children } = props
  if (motion == null) return <View style={style}>{children}</View>
  return (
    <Animated.View {...motion} style={style}>
      {children}
    </Animated.View>
  )
}

/**
 * The ground drawn over a half's later rows as they are first drawn, which
 * fades to show them and is then gone. One view fades however many rows
 * there are: on the phone, each frame of an animated view draws a copy of it
 * and all it holds, and one that has settled goes on costing every commit.
 */
function LaterCover(props: {
  opacity: SharedValue<number>
  ground: string
  top: number
  height: number
}): React.ReactElement | null {
  const { opacity, ground, top, height } = props
  const [gone, setGone] = useState(false)
  useAnimatedReaction(
    () => opacity.value === 0,
    faded => {
      if (faded) scheduleOnRN(setGone, true)
    }
  )
  const fading = useAnimatedStyle(() => ({ opacity: opacity.value }))
  if (gone) return null
  return (
    <Animated.View
      testID="later-cover"
      aria-hidden
      style={[COVER, { top, height, backgroundColor: ground }, fading]}
    />
  )
}

const COVER = {
  position: 'absolute',
  left: 0,
  right: 0,
  pointerEvents: 'none'
} satisfies ViewStyle

const getStyles = cacheStyles((theme: Theme) => ({
  table: { flexDirection: 'row' },
  figures: { flex: 1 },
  compactFigures: { flexGrow: 0, flexShrink: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: theme.rem(0.5)
  },
  compactNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: theme.rem(0.75)
  },
  compactFigureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: theme.rem(0.75)
  },
  headRule: {
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  totalRow: {
    borderTopWidth: 1,
    borderTopColor: theme.defaultBorderColor
  },
  heading: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.6875),
    fontWeight: '700',
    color: theme.secondaryTextColor
  },
  compactHeading: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  cell: { flexShrink: 0, textAlign: 'right' },
  easedCell: { flexShrink: 0 },
  value: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    fontVariant: ['tabular-nums'],
    color: theme.primaryTextColor
  },
  compactValue: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    fontVariant: ['tabular-nums'],
    color: theme.primaryTextColor
  },
  strong: {
    fontFamily: theme.boldTextFont,
    fontWeight: '700'
  }
}))
