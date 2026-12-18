import React, { useMemo, useState } from 'react'
import { Dimensions, Text, View } from 'react-native'

import { compactClockLabel } from '../../common/clockText'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CardThemeScope } from './ActionRow'
import { ListCard } from './ListCard'
import { WEEK_COLUMNS, type WeekColumnSize } from './weekScheduleDays'
import {
  AXIS_WIDTH_REM,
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
}

/** The hours the axis labels, midnight to 11 PM. */
const HOURS = Array.from({ length: 24 }, (_, hour) => hour)

/** Until measured: the day button's 36-point shell. */
const DAY_BUTTON_HEIGHT = 36

/** Until measured: a time field's 3 rem. */
const FIELD_HEIGHT_REM = 3

/**
 * The week's card and layout: the time axis at the left, outside the sideways
 * scroll, and the seven columns in a `WideTable`, the day buttons in one row
 * above the fields.
 *
 * Seven columns share a card wide enough to give each 4.5 rem, up to 8 rem,
 * past which the week stays centred; a narrower card, such as a phone's,
 * shares its width among four, each still at least 4.5 rem, and scrolls to
 * the rest, the axis staying put behind a rule, as the division grid's names
 * do. A column under 6 rem is `compact`. The axis is padded from the card's left edge, and the
 * columns end the same inset from its right, as the division grid's names and
 * cells do. `inCard` leaves the card, and its theme, to the host.
 */
export function WeekScheduleFrame({
  inCard,
  renderDayButton,
  renderColumn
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
  const [heads, setHeads] = useState<{ days?: number; start?: number }>({})
  // A height measured again unchanged, as a column's width settles, sets
  // nothing.
  const measured = (part: 'days' | 'start', height: number): void => {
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
  const axisTop =
    (heads.days ?? DAY_BUTTON_HEIGHT) +
    gap +
    (heads.start ?? theme.rem(FIELD_HEIGHT_REM)) +
    gap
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
      style={styles.frame}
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
        <View style={styles.table}>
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
  frame: {
    paddingTop: theme.rem(theme.spaceXlRem),
    paddingBottom: theme.rem(theme.spaceXlRem)
  },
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
  row: { flexDirection: 'row' as const },
  day: { alignItems: 'center' as const },
  column: { flexDirection: 'column' as const }
}))
