import React, { useRef } from 'react'
import {
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import {
  battingTotals,
  type ReplayBoxScore as Box,
  type ReplaySide
} from '../../common/replay/replayBoxScore'
import { ordinal } from '../../common/scoring/lineup'
import { scaledSize } from '../components/FrozenNameTable'
import { InPlaceFade } from '../components/InPlaceFade'
import type { RowMotion } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { useStateMotion } from '../components/stateMotion'
import { TableRows } from '../components/TableRows'
import { useInsets } from '../platform/safeArea'
import {
  replayBattingLabels,
  replayBoxLabelsFor,
  replayPitchingFigures,
  replayPitchingLabelsFor,
  replayPitchingTotals
} from '../screens/boxScoreLabels'
import { StatsKey } from '../screens/StatsKey'
import { scoringSurface as surface } from '../theme/scoringSurface'
import { useTheme } from '../theme/ThemeContext'

export interface ReplayBoxScoreProps {
  box: Box
  /** Room left clear under the last row, for the pause button. */
  bottomInset?: number
  /** Who may be opened, by their id on these lines; anybody else is text. */
  players?: ReadonlyMap<number, string>
  onOpenPlayer?: (userId: string, name: string) => void
}

const NAME = 112
const LINE_ROW = 22
const COLUMN = 30
/** LBFP's column, whose head is wider than the others'. */
const WIDE_COLUMN = 38

/**
 * The replay's box score as of the step on screen: the line score, then each
 * side's batters in batting order and pitchers in the order they pitched, on
 * the scoring screen's dark green.
 *
 * A row that joins or leaves a table fades in or out, those below it slide,
 * and the table eases its height, moving what is below it. An inning that
 * begins, or is stepped back, cross-fades the line score.
 *
 * Kept while its props are: scoring draws the panel beside it again on every
 * tick and drag frame.
 */
export const ReplayBoxScore = React.memo(function ReplayBoxScore(
  props: ReplayBoxScoreProps
): React.ReactElement {
  const { box } = props
  const theme = useTheme()
  const insets = useInsets()
  const { fontScale } = useWindowDimensions()
  const text = (
    value: string | number,
    options: { width?: number; strong?: boolean; color?: string } = {}
  ): React.ReactElement => (
    <Text
      numberOfLines={1}
      style={{
        width: options.width ?? COLUMN,
        textAlign: options.width === NAME ? 'left' : 'center',
        color: options.color ?? surface.text,
        fontFamily:
          options.strong === true
            ? theme.semiBoldTextFont
            : theme.regularTextFont,
        fontSize: 12
      }}
    >
      {value}
    </Text>
  )
  const innings = Math.max(box.away.innings.length, box.home.innings.length)
  // Every row one fixed height in both halves, which is what keeps a name level
  // with its figures whatever its text measures.
  const lineCell = {
    height: scaledSize(LINE_ROW, fontScale),
    justifyContent: 'center'
  } as const
  const lineHead = {
    ...lineCell,
    borderBottomWidth: 1,
    borderBottomColor: surface.divider,
    paddingBottom: 3
  }
  const lineRow = (side: ReplaySide): React.ReactElement => (
    <View style={[lineCell, { flexDirection: 'row', alignItems: 'center' }]}>
      {Array.from({ length: innings }, (_, i) => (
        <React.Fragment key={i}>
          {text(side.innings[i] == null ? '' : String(side.innings[i]))}
        </React.Fragment>
      ))}
      {text(side.runs, { strong: true })}
      {text(side.hits ?? '—')}
      {text(side.errors ?? '—')}
    </View>
  )
  const columnWidth = (label: string): number =>
    label === 'LBFP' ? scaledSize(WIDE_COLUMN, fontScale) : COLUMN
  const heading = (
    title: string,
    label: string,
    columns: string[]
  ): React.ReactElement => (
    <View style={{ paddingTop: 12 }}>
      <Text
        style={{
          color: surface.activeText,
          fontFamily: theme.semiBoldTextFont,
          fontSize: 13,
          paddingBottom: 4
        }}
      >
        {title}
      </Text>
      <View
        style={{
          flexDirection: 'row',
          paddingBottom: 3,
          borderBottomWidth: 1,
          borderBottomColor: surface.divider
        }}
      >
        {text(label, { width: NAME, strong: true, color: surface.accent })}
        {columns.map(column => (
          <React.Fragment key={column}>
            {text(column, {
              width: columnWidth(column),
              color: surface.accent
            })}
          </React.Fragment>
        ))}
      </View>
    </View>
  )
  const row = (
    key: string,
    current: boolean,
    motion: RowMotion,
    cells: React.ReactNode[]
  ): React.ReactElement => (
    <BoxRow key={key} current={current} motion={motion}>
      {cells.map((cell, index) => (
        <React.Fragment key={index}>{cell}</React.Fragment>
      ))}
    </BoxRow>
  )
  /** A line's name, which opens them when this reader may. */
  const nameCell = (
    id: number,
    name: string,
    shown = name
  ): React.ReactNode => {
    const userId = props.players?.get(id)
    const cell = text(shown, { width: NAME })
    const { onOpenPlayer } = props
    if (userId == null || onOpenPlayer == null) return cell
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${name}`}
        onPress={() => {
          onOpenPlayer(userId, name)
        }}
        // A taller target than its row, overhanging both sides.
        style={{ minHeight: 44, marginVertical: -11, justifyContent: 'center' }}
      >
        {cell}
      </Pressable>
    )
  }
  /**
   * A table's last line: its columns added up, under a name that is nobody,
   * so it is never the batter or the pitcher on screen.
   */
  const totalsRow = (
    key: string,
    motion: RowMotion,
    cells: React.ReactNode[]
  ): React.ReactElement =>
    row(key, false, motion, [
      text('Totals', { width: NAME, strong: true }),
      ...cells
    ])
  const pitchingLabels = replayPitchingLabelsFor(box.statFlags)
  /** A side's pitching figures, each under its heading. */
  const pitchingCells = (
    figures: Array<string | number>,
    strong = false
  ): React.ReactNode[] =>
    figures.map((figure, index) =>
      text(figure, { width: columnWidth(pitchingLabels[index]), strong })
    )
  /**
   * A side's two tables. The lines of one that had none grow in under their
   * heading, as a roster read late fills the side, and shrink out as they were.
   */
  const team = (side: ReplaySide): React.ReactElement => {
    const hitting = battingTotals(side.batting)
    return (
      <View key={side.name}>
        {heading(`${side.name} batting`, 'Batter', replayBattingLabels)}
        <Reveal resizes eases shown={side.batting.length > 0}>
          <TableRows order={side.batting.map(line => line.id).join(' ')}>
            {motion => (
              <>
                {side.batting.map(line =>
                  row(`b${line.id}`, line.current, motion, [
                    nameCell(
                      line.id,
                      line.name,
                      `${line.sub ? '  ' : ''}${line.name}`
                    ),
                    text(line.ab),
                    text(line.r),
                    text(line.h),
                    text(line.rbi),
                    text(line.bb),
                    text(line.k)
                  ])
                )}
                {totalsRow(
                  `b-totals-${side.name}`,
                  motion,
                  [
                    hitting.ab,
                    hitting.r,
                    hitting.h,
                    hitting.rbi,
                    hitting.bb,
                    hitting.k
                  ].map(figure => text(figure, { strong: true }))
                )}
              </>
            )}
          </TableRows>
        </Reveal>
        {heading(`${side.name} pitching`, 'Pitcher', pitchingLabels)}
        <Reveal resizes eases shown={side.pitching.length > 0}>
          <TableRows order={side.pitching.map(line => line.id).join(' ')}>
            {motion => (
              <>
                {side.pitching.map(line =>
                  row(`p${line.id}`, line.current, motion, [
                    nameCell(line.id, line.name),
                    ...pitchingCells(replayPitchingFigures(line, box.statFlags))
                  ])
                )}
                {totalsRow(
                  `p-totals-${side.name}`,
                  motion,
                  pitchingCells(
                    replayPitchingTotals(side.pitching, box.statFlags),
                    true
                  )
                )}
              </>
            )}
          </TableRows>
        </Reveal>
      </View>
    )
  }
  return (
    <ScrollView
      testID="replay-box-score"
      style={{ flex: 1, backgroundColor: surface.canvas }}
      contentContainerStyle={{
        paddingHorizontal: 12,
        paddingTop: 8,
        paddingBottom: props.bottomInset ?? 96 + insets.bottom,
        alignItems: 'center'
      }}
    >
      {box.from != null && (
        <Text
          style={{
            alignSelf: 'stretch',
            textAlign: 'center',
            color: surface.secondaryText,
            fontFamily: theme.regularTextFont,
            fontSize: 12,
            paddingBottom: 6
          }}
        >
          {`Stats from the ${box.from.half} of the ${ordinal(box.from.inning)} — earlier innings were imported`}
        </Text>
      )}
      {/*
        The line score and the tables, each as wide as its widest row and
        centred. A long game's line score outgrows the side deck from five
        innings and a phone held upright from six: its team names stay where
        they are while the innings and R/H/E scroll beside them, rather than
        the runs being cut off.
      */}
      <InPlaceFade id={String(innings)} style={{ alignSelf: 'stretch' }}>
        <View
          testID="replay-box-score-line"
          style={{
            alignSelf: 'center',
            maxWidth: '100%',
            flexDirection: 'row'
          }}
        >
          <View>
            <View style={lineHead} />
            {(
              [
                ['away', box.away],
                ['home', box.home]
              ] as const
            ).map(([key, side]) => (
              <View key={key} style={lineCell}>
                {text(side.name, { width: NAME, strong: true })}
              </View>
            ))}
          </View>
          <LineFigures>
            <View
              style={[lineHead, { flexDirection: 'row', alignItems: 'center' }]}
            >
              {Array.from({ length: innings }, (_, i) => (
                <React.Fragment key={i}>
                  {text(i + 1, { color: surface.accent })}
                </React.Fragment>
              ))}
              {text('R', { color: surface.accent })}
              {text('H', { color: surface.accent })}
              {text('E', { color: surface.accent })}
            </View>
            {lineRow(box.away)}
            {lineRow(box.home)}
          </LineFigures>
        </View>
      </InPlaceFade>
      <ScrollView
        horizontal
        testID="replay-box-score-tables"
        style={{ alignSelf: 'center', maxWidth: '100%' }}
      >
        <View testID="replay-box-score-column">
          {team(box.away)}
          {team(box.home)}
        </View>
      </ScrollView>
      <StatsKey
        kind="box"
        columns={replayBoxLabelsFor(box.statFlags)}
        color={surface.text}
      />
    </ScrollView>
  )
})

/**
 * The line score's innings and totals, scrolled to the inning being played
 * and R, H and E, not the first innings. Its scroll is its own, since the
 * copy it takes the place of goes only after it has come.
 */
function LineFigures({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  const figures = useRef<React.ComponentRef<typeof ScrollView>>(null)
  return (
    <ScrollView
      testID="replay-box-score-line-figures"
      ref={figures}
      horizontal
      onContentSizeChange={() => {
        figures.current?.scrollToEnd({ animated: false })
      }}
      style={{ flexShrink: 1 }}
    >
      <View>{children}</View>
    </ScrollView>
  )
}

/**
 * One line of a table. The batter's and the pitcher's on screen are lit, and
 * the light fades from one line to the next as they change.
 */
function BoxRow({
  current,
  motion,
  children
}: {
  current: boolean
  motion: RowMotion
  children: React.ReactNode
}): React.ReactElement {
  const { timing } = useStateMotion()
  const lit = useSharedValue(current ? 1 : 0)
  React.useEffect(() => {
    lit.value = timing(current ? 1 : 0)
  }, [lit, current, timing])
  const light = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      lit.value,
      [0, 1],
      [surface.idle, surface.active]
    )
  }))
  return (
    <Animated.View
      {...motion}
      testID={current ? 'replay-box-current' : undefined}
      style={[
        {
          flexDirection: 'row',
          paddingVertical: 4,
          borderBottomWidth: 1,
          borderBottomColor: surface.canvas
        },
        light
      ]}
    >
      {children}
    </Animated.View>
  )
}
