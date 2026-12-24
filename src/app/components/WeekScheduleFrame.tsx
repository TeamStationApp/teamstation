import React, { useLayoutEffect, useMemo, useState } from 'react'
import {
  Dimensions,
  PixelRatio,
  Platform,
  StyleSheet,
  Text,
  View,
  type ViewStyle
} from 'react-native'
import Animated from 'react-native-reanimated'

import { compactClockLabel } from '../../common/clockText'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CardThemeScope } from './ActionRow'
import { START_FRAMES } from './drawnStart'
import { FIELD_HEIGHT_REM } from './keyboardGap'
import { ListCard } from './ListCard'
import { useEasedOpacity } from './presenceMotion'
import { useLeaving } from './Reveal'
import { WEEK_COLUMNS, type WeekColumnSize } from './weekScheduleDays'
import {
  AXIS_WIDTH_REM,
  NARROW_COLUMNS,
  pointsAt,
  timeOf,
  TRACK_HEIGHT_REM,
  weekLayout
} from './weekScheduleGeometry'
import { WideTable, type WideTableSpan } from './WideTable'

/** One column's parts below its day button, top to bottom. */
export interface WeekColumnParts {
  start: React.ReactNode
  track: React.ReactNode
  end: React.ReactNode
}

/** A message over the week, by the field it is about. */
export interface WeekFrameMessage {
  /** The field's row: the start fields above the tracks, or the end fields. */
  row: 'start' | 'end'
  /** The field's column, 0 (Monday) to 6. */
  index: number
  /** Its words, which name it: new words fade in where the last fade out. */
  text: string
  /** What draws it, as wide as its text, padded by `spaceXsRem`. */
  node: React.ReactNode
}

export interface WeekScheduleFrameProps {
  /** The host holds the week in a card of its own: draw no card and no second `CardThemeScope`. */
  inCard: boolean
  /** Column `index` (0 is Monday … 6 Sunday, `WEEK_COLUMNS`) its day button, at the column's size. */
  renderDayButton: (index: number, size: WeekColumnSize) => React.ReactNode
  /**
   * Column `index` its start field, track and end field, at the column's
   * size; `span` is the column's place along the sideways table, for a field
   * to bring its whole column into view as it takes the focus.
   */
  renderColumn: (
    index: number,
    size: WeekColumnSize,
    span: WideTableSpan
  ) => WeekColumnParts
  /** Why a typed time was refused, drawn directly under its field's row. */
  message?: WeekFrameMessage
}

/** A line of a message, at the standard text size. */
export const MESSAGE_LINE_REM = 1.25

/** The longest message's width on one line, with a little over. */
const MESSAGE_WIDTH_REM = 15

/** The hours the axis labels, midnight to 11 PM. */
const HOURS = Array.from({ length: 24 }, (_, hour) => hour)

/** Until measured: the day button's 36-point shell. */
const DAY_BUTTON_HEIGHT = 36

/**
 * The week's card and layout: the time axis at the left, outside the sideways
 * scroll, and the seven columns in a `WideTable`, the day buttons in one row
 * above the fields.
 *
 * Seven columns share a card wide enough to give each 4.5 rem, up to 8 rem,
 * past which the week stays centred; a narrower card, such as a phone's,
 * shares its width among four, each still at least 4.5 rem, and scrolls to
 * the rest, the axis staying put behind a rule, as the division grid's names
 * do. A column under 6 rem is `compact`. The axis is padded from the card's
 * left edge, and the columns end the same inset from its right, as the division grid's names and
 * cells do. `inCard` leaves the card, and its theme, to the host.
 *
 * A `message` lies over the week, `gap` under its field's row, and moves
 * nothing: under the start fields it is over the tracks' tops, and under the
 * end fields over the frame's empty foot, which is always tall enough for
 * it. It is outside the sideways scroll: at the first visible column where
 * the week scrolls, and at its field's column where all seven fit.
 */
export function WeekScheduleFrame({
  inCard,
  renderDayButton,
  renderColumn,
  message
}: WeekScheduleFrameProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const pt = theme.rem(1)
  const inset = theme.rem(theme.cardContentInsetRem)
  const gap = theme.rem(theme.spaceXsRem)
  const axis = inset + AXIS_WIDTH_REM * pt
  // Until the frame is measured, the window less the screen's margins. The
  // window is read once, not followed: a new width reaches the week through
  // the frame's own layout, and a change of the window's height alone (a
  // keyboard, a pinch) draws no week.
  const [width, setWidth] = useState<number>()
  const [estimate] = useState(() => Dimensions.get('window').width)
  const [heads, setHeads] = useState<{
    days?: number
    start?: number
    table?: number
  }>({})
  // A height measured again unchanged, as a column's width settles, sets
  // nothing.
  const measured = (part: 'days' | 'start' | 'table', height: number): void => {
    setHeads(current =>
      current[part] === height ? current : { ...current, [part]: height }
    )
  }
  const layout = weekLayout((width ?? estimate - 2 * inset) / pt, {
    insetRem: inset / pt,
    gapRem: gap / pt
  })
  const size: WeekColumnSize = {
    widthRem: layout.widthRem,
    compact: layout.compact
  }
  const column = Math.floor(layout.widthRem * pt)
  const week = axis + WEEK_COLUMNS.length * (column + gap) + inset
  // The table pads its own end; the columns end `inset` from the card's.
  const after = Math.max(0, inset - theme.rem(theme.spaceSmRem))
  // The axis's midnight level with the tracks' tops.
  const fields = heads.start ?? theme.rem(FIELD_HEIGHT_REM)
  const axisTop = (heads.days ?? DAY_BUTTON_HEIGHT) + gap + fields + gap
  // The columns' part of the frame, and the widest a message is in it.
  const table = (width ?? estimate - 2 * inset) - axis
  const widest = layout.scrolls
    ? table - gap
    : NARROW_COLUMNS * (column + gap) - gap
  const foot = messageFoot(theme, widest)
  // Under the end fields, and under the scrollbar where a browser's takes room
  // there.
  const endsAt = Math.max(
    axisTop + theme.rem(TRACK_HEIGHT_REM) + gap + fields,
    heads.table ?? 0
  )
  const { row, index: at = 0, text, node } = message ?? {}
  const inEnds = row === 'end'
  // Built once for each place, so a week drawn again with its message
  // standing draws the message no more.
  const face = useMemo(() => {
    if (node == null) return null
    const side: ViewStyle = layout.scrolls
      ? { left: gap }
      : at < NARROW_COLUMNS
        ? { left: gap + at * (column + gap) }
        : { right: inset + (WEEK_COLUMNS.length - 1 - at) * (column + gap) }
    const place: ViewStyle = {
      position: 'absolute',
      top: inEnds ? endsAt + gap : axisTop,
      maxWidth: widest,
      ...side
    }
    return <View style={place}>{node}</View>
  }, [
    at,
    axisTop,
    column,
    endsAt,
    gap,
    inEnds,
    inset,
    layout.scrolls,
    node,
    widest
  ])
  // New words, or the same ones in another place, are another message.
  const name =
    message == null ? undefined : `${row} ${layout.scrolls ? '' : at} ${text}`
  const faces = useMemo(
    () => (name == null ? [] : [{ name, face }]),
    [name, face]
  )
  const { entries, gone } = useLeaving(faces, faceName)
  // The axis's labels depend on the theme alone: built once, so a week's
  // render reconciles none of them.
  const labels = useMemo(() => {
    const hourStyles = getStyles(theme)
    const tops = getHourTops(theme)
    return HOURS.map(hour => (
      <Text
        key={hour}
        numberOfLines={1}
        style={[hourStyles.hour, tops[String(hour)]]}
      >
        {compactClockLabel(timeOf(hour * 60))}
      </Text>
    ))
  }, [theme])
  const frame = (
    <View
      testID="week-frame"
      style={[styles.frame, { paddingBottom: foot }]}
      onLayout={event => {
        setWidth(event.nativeEvent.layout.width)
      }}
    >
      <View
        style={[
          styles.week,
          !layout.scrolls && { width: week, alignSelf: 'center' }
        ]}
      >
        <View
          testID="week-axis"
          style={[
            styles.axis,
            layout.scrolls && styles.axisRule,
            { width: axis, paddingTop: axisTop }
          ]}
        >
          <View style={[styles.hours, layout.scrolls && styles.hoursRuled]}>
            {labels}
          </View>
        </View>
        <View
          style={styles.table}
          onLayout={
            Platform.OS === 'web'
              ? event => {
                  measured('table', event.nativeEvent.layout.height)
                }
              : undefined
          }
        >
          <WideTable>
            <View
              style={styles.row}
              onLayout={event => {
                measured('days', event.nativeEvent.layout.height)
              }}
            >
              {WEEK_COLUMNS.map((day, index) => (
                <View
                  key={day.key}
                  style={[styles.day, { width: column, marginLeft: gap }]}
                >
                  {renderDayButton(index, size)}
                </View>
              ))}
            </View>
            <View style={[styles.row, { marginTop: gap }]}>
              {WEEK_COLUMNS.map((day, index) => {
                const parts = renderColumn(index, size, {
                  x: gap + index * (column + gap),
                  width: column
                })
                return (
                  <View
                    key={day.key}
                    style={[
                      styles.column,
                      { width: column, marginLeft: gap, rowGap: gap }
                    ]}
                  >
                    <View
                      onLayout={
                        index === 0
                          ? event => {
                              measured('start', event.nativeEvent.layout.height)
                            }
                          : undefined
                      }
                    >
                      {parts.start}
                    </View>
                    {parts.track}
                    {parts.end}
                  </View>
                )
              })}
              <View style={{ width: after }} />
            </View>
          </WideTable>
          {/* As tall as the week and its foot: Android gives a screen
              reader no more of a view than its parents' own boxes hold. */}
          <View
            testID="week-message"
            style={[styles.over, { height: endsAt + foot }]}
          >
            {entries.map(({ key, item, shown }) => (
              <MessageFace
                key={key}
                shown={shown}
                onGone={() => {
                  gone(key)
                }}
              >
                {item.face}
              </MessageFace>
            ))}
          </View>
        </View>
      </View>
    </View>
  )
  if (inCard) return frame
  return (
    <CardThemeScope>
      <ListCard>{frame}</ListCard>
    </CardThemeScope>
  )
}

/** A message as it is drawn, and what names it. */
interface Face {
  name: string
  face: React.ReactNode
}

const faceName = ({ name }: Face): string => name

/**
 * One message, which fades in and out where it stands, easing to a stop. As it
 * goes it is read out no more, and `onGone` hears once it has.
 */
function MessageFace({
  shown,
  onGone,
  children
}: {
  shown: boolean
  onGone: () => void
  children: React.ReactNode
}): React.ReactElement {
  // Drawn first at nothing, for the fade to start from.
  const [drawn, setDrawn] = useState(false)
  useLayoutEffect(() => {
    setDrawn(true)
  }, [])
  const fade = useEasedOpacity(
    shown && drawn ? 1 : 0,
    Platform.OS === 'web' ? 0 : START_FRAMES,
    reached => {
      if (reached === 0) onGone()
    }
  )
  return (
    <Animated.View aria-hidden={!shown} style={[StyleSheet.absoluteFill, fade]}>
      {children}
    </Animated.View>
  )
}

/**
 * The frame's empty foot: the usual space, or the room a message under the
 * end fields takes at the phone's text size, whether or not one shows, so
 * that none moves the page. Text wraps at words, so past a line and three
 * quarters its lines are counted one over.
 */
function messageFoot(theme: Theme, widest: number): number {
  const scale = Math.max(PixelRatio.getFontScale(), 1)
  const pad = theme.rem(theme.spaceXsRem)
  const across = (theme.rem(MESSAGE_WIDTH_REM) * scale) / (widest - 2 * pad)
  const lines = Math.ceil(across) + (across > 1.75 ? 1 : 0)
  // The gap over it, its lines, and its padding above and below them.
  return Math.max(
    theme.rem(theme.spaceXlRem),
    pad + lines * theme.rem(MESSAGE_LINE_REM) * scale + 2 * pad
  )
}

/** Each hour's label, level with its line: one sheet per theme. */
const getHourTops = cacheStyles((theme: Theme) =>
  Object.fromEntries(
    HOURS.map(hour => [
      String(hour),
      {
        top: pointsAt(hour * 60, theme.rem(TRACK_HEIGHT_REM)) - theme.rem(1) / 2
      }
    ])
  )
)

const getStyles = cacheStyles((theme: Theme) => ({
  // The margins left for flicking the screen up and down.
  frame: { paddingTop: theme.rem(theme.spaceXlRem) },
  week: { flexDirection: 'row' as const },
  axis: {
    flexShrink: 0,
    paddingLeft: theme.rem(theme.cardContentInsetRem)
  },
  // A rule down the axis's side, where the columns slide under.
  axisRule: {
    borderRightWidth: 1,
    borderRightColor: theme.defaultBorderColor
  },
  hours: { height: theme.rem(TRACK_HEIGHT_REM) },
  // The labels clear of the rule.
  hoursRuled: { marginRight: theme.rem(theme.spaceXsRem) },
  hour: {
    position: 'absolute' as const,
    left: 0,
    right: 0,
    textAlign: 'right' as const,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    lineHeight: theme.rem(1),
    color: theme.secondaryTextColor
  },
  // As wide as the columns, or the rest of the card, scrolling within it.
  table: { flexGrow: 1, flexShrink: 1 },
  // Over the columns, whose tracks still take every touch.
  over: {
    position: 'absolute' as const,
    top: 0,
    left: 0,
    right: 0,
    pointerEvents: 'none' as const
  },
  row: { flexDirection: 'row' as const },
  day: { alignItems: 'center' as const },
  column: { flexDirection: 'column' as const }
}))
