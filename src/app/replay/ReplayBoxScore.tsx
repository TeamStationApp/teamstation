import React, { memo, useEffect, useRef } from 'react'
import {
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, {
  interpolateColor,
  LayoutAnimationConfig,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import {
  battingTotals,
  pitchingTotals,
  type ReplayBoxScore as Box,
  type ReplaySide
} from '../../common/replay/replayBoxScore'
import { ordinal } from '../../common/scoring/lineup'
import { CrossFade } from '../components/CrossFade'
import { scaledSize } from '../components/FrozenNameTable'
import {
  EASE_OUT,
  type RowMotion,
  useRowMotion
} from '../components/presenceMotion'
import { ReducedCrossFade } from '../components/ReducedCrossFade'
import { Reveal } from '../components/Reveal'
import { useInsets } from '../platform/safeArea'
import {
  replayBattingLabels,
  replayBoxLabels,
  replayPitchingLabels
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

/** The colour passes from row to row as fast as what comes in place fades. */
const LIGHT = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/**
 * The replay's box score as of the step on screen: the line score, then each
 * side's batters in batting order and pitchers in the order they pitched, on
 * the scoring screen's dark green.
 *
 * A row that joins or leaves a side fades in or out, those below it slide,
 * and the side eases its height, moving what is below it. With Reduce Motion
 * on the tables and key cross-fade instead.
 * An inning that begins, or is stepped back, cross-fades the line score.
 *
 * It is drawn again only for a change of what it is given: its hosts draw
 * themselves many times a play, on the scoring screen's clock above all.
 */
export const ReplayBoxScore = memo(function ReplayBoxScore(
  props: ReplayBoxScoreProps
): React.ReactElement {
  const { box } = props
  const theme = useTheme()
  const insets = useInsets()
  const { fontScale } = useWindowDimensions()
  // Who each side draws a row for, as a key.
  const arrangement = [box.away, box.home]
    .map(side =>
      [side.batting, side.pitching]
        .map(lines => lines.map(line => line.id).join(','))
        .join(';')
    )
    .join('|')
  const motion = useRowMotion(arrangement)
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
  const pitchingWidth = (index: number): number =>
    replayPitchingLabels[index] === 'LBFP'
      ? scaledSize(WIDE_COLUMN, fontScale)
      : COLUMN
  const heading = (
    title: string,
    label: string,
    columns: string[],
    widthOf: (index: number) => number = () => COLUMN
  ): React.ReactElement => (
    <Animated.View {...motion} style={{ paddingTop: 12 }}>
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
        {columns.map((column, index) => (
          <React.Fragment key={column}>
            {text(column, { width: widthOf(index), color: surface.accent })}
          </React.Fragment>
        ))}
      </View>
    </Animated.View>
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
    cells: Array<string | number>,
    widthOf: (index: number) => number = () => COLUMN
  ): React.ReactElement => (
    <PlayerRow key={key} current={false} motion={motion}>
      {text('Totals', { width: NAME, strong: true })}
      {cells.map((cell, index) => (
        <React.Fragment key={index}>
          {text(cell, { width: widthOf(index), strong: true })}
        </React.Fragment>
      ))}
    </PlayerRow>
  )
  const team = (side: ReplaySide): React.ReactElement => {
    const hitting = battingTotals(side.batting)
    const throwing = pitchingTotals(side.pitching)
    return (
      <View>
        {heading(`${side.name} batting`, 'Batter', replayBattingLabels)}
        {side.batting.map(line => (
          <PlayerRow key={`b${line.id}`} current={line.current} motion={motion}>
            {nameCell(
              line.id,
              line.name,
              `${line.sub ? '  ' : ''}${line.name}`
            )}
            {text(line.ab)}
            {text(line.r)}
            {text(line.h)}
            {text(line.rbi)}
            {text(line.bb)}
            {text(line.k)}
          </PlayerRow>
        ))}
        {side.batting.length > 0 &&
          totalsRow(`b-totals-${side.name}`, [
            hitting.ab,
            hitting.r,
            hitting.h,
            hitting.rbi,
            hitting.bb,
            hitting.k
          ])}
        {heading(
          `${side.name} pitching`,
          'Pitcher',
          replayPitchingLabels,
          pitchingWidth
        )}
        {side.pitching.map(line => (
          <PlayerRow key={`p${line.id}`} current={line.current} motion={motion}>
            {nameCell(line.id, line.name)}
            {[
              line.ip,
              line.h,
              line.r,
              line.er,
              line.bb,
              line.k,
              line.hbp ?? '—',
              line.pc ?? '—',
              line.lbfp ?? '—',
              line.strikes ?? '—'
            ].map((figure, index) => (
              <React.Fragment key={index}>
                {text(figure, { width: pitchingWidth(index) })}
              </React.Fragment>
            ))}
          </PlayerRow>
        ))}
        {side.pitching.length > 0 &&
          totalsRow(
            `p-totals-${side.name}`,
            [
              throwing.ip,
              throwing.h,
              throwing.r,
              throwing.er,
              throwing.bb,
              throwing.k,
              throwing.hbp ?? '—',
              throwing.pc ?? '—',
              // One pitcher's count at his last batter: it does not add up.
              '—',
              throwing.strikes ?? '—'
            ],
            pitchingWidth
          )}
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
      <CrossFade id={String(innings)} style={{ alignSelf: 'stretch' }}>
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
      </CrossFade>
      <View style={{ alignSelf: 'stretch' }}>
        <ReducedCrossFade
          shows={arrangement}
          style={{ alignItems: 'center' }}
          testID="replay-box-score-rows"
        >
          <ScrollView
            horizontal
            testID="replay-box-score-tables"
            style={{ alignSelf: 'center', maxWidth: '100%' }}
          >
            <View testID="replay-box-score-column">
              <Reveal resizes testID="replay-box-side-away">
                <LayoutAnimationConfig skipExiting>
                  {team(box.away)}
                </LayoutAnimationConfig>
              </Reveal>
              <Reveal resizes testID="replay-box-side-home">
                <LayoutAnimationConfig skipExiting>
                  {team(box.home)}
                </LayoutAnimationConfig>
              </Reveal>
            </View>
          </ScrollView>
          <StatsKey kind="box" columns={replayBoxLabels} color={surface.text} />
        </ReducedCrossFade>
      </View>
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
 * A row of the tables. The batter at the plate's and the pitcher on the
 * mound's are lit: as the play moves on, the colour fades from one row as it
 * comes to the next. A row that joins lit is lit from the start.
 */
function PlayerRow({
  current,
  motion,
  children
}: {
  current: boolean
  motion: RowMotion
  children: React.ReactNode
}): React.ReactElement {
  const light = useSharedValue(current ? 1 : 0)
  useEffect(() => {
    light.value = withTiming(current ? 1 : 0, LIGHT)
  }, [current, light])
  const lit = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      light.value,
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
        lit
      ]}
    >
      {children}
    </Animated.View>
  )
}
