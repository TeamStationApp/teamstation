import React, { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import {
  formatDateRange,
  presetFrame,
  presetOf,
  type SeasonName
} from '../../common/seasonTimeFrames'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { blanksBefore, WEEKDAY_LETTERS } from './calendarWeek'
import { CancelAction } from './CancelAction'
import { InPlaceFade } from './InPlaceFade'
import { PillButton } from './PillTabs'
import { type RadioChoice, RadioRows } from './RadioRows'
import { Reveal } from './Reveal'
import { useFadeThrough } from './useFadeThrough'
import { useMotionPreference } from './useMotionPreference'
import { Wheel } from './Wheel'

/** How far either side of the years in play the year wheel reaches. */
export const YEAR_REACH = 50

/**
 * The years the year wheel offers: `YEAR_REACH` either side of the years in
 * play (the one on the pill, this one), inside the calendar's own year
 * field's bounds, 1900 to 9999. A window, so the wheel mounts a hundred-odd
 * rows rather than eight thousand.
 */
export function timeFrameYears(...years: number[]): number[] {
  const first = Math.max(1900, Math.min(...years) - YEAR_REACH)
  const last = Math.min(9999, Math.max(...years) + YEAR_REACH)
  return Array.from({ length: last - first + 1 }, (unused, i) => first + i)
}

export interface DateRangePickerProps {
  initial?: { startsOn: string; endsOn: string }
  now?: Date
  singleDay?: boolean
  /**
   * Whether it is laid out for a single day: as `singleDay` when left out. A
   * host that fades the calendar out to change its layout unseen, with Reduce
   * Motion on, turns it after `singleDay`, which a tap goes by at once.
   */
  singleDayLayout?: boolean
  /**
   * Offers the year and its four seasons above the title. A season fills in
   * the same draft range two taps on the calendar do.
   */
  seasons?: boolean
  /**
   * Its own changes move: a new title, month or chosen day fades over the
   * old, a longer month eases it taller, and the year step and the calendar
   * give way to each other.
   */
  animated?: boolean
  children?: React.ReactNode
  /**
   * Choices other than a range, such as `No end date`, between the primary
   * and Cancel. Each is given the first day tapped, if any; one that
   * `needsStart` stays disabled until there is one.
   */
  other?: Array<{
    label: string
    onPress: (start: string | undefined) => void
    needsStart?: boolean
  }>
  onChoose: (range: { startsOn: string; endsOn: string }) => void
  onCancel: () => void
}

/** A year's seasons as rows, each one's name read out with the year. */
function seasonRows(year: number): Array<RadioChoice<SeasonName>> {
  const named: ReadonlyArray<[SeasonName, string]> = [
    ['Winter', lstrings.season_winter],
    ['Spring', lstrings.season_spring],
    ['Summer', lstrings.season_summer],
    ['Fall', lstrings.season_fall]
  ]
  return named.map(([key, label]) => ({
    key,
    label,
    accessibilityLabel: `${label} ${year}`
  }))
}

/**
 * Every word of the months' names, a line each: as wide as the widest of
 * them, it is the room the month between Previous and Next always has, so
 * that the row is laid out the same way whichever month is on show.
 */
function monthWordsEach(): string {
  const words = Array.from({ length: 12 }, (unused, at) =>
    new Date(2000, at, 1)
      .toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
      .split(/\s+/)
  )
  return [...new Set(words.flat())].join('\n')
}

/** Two empty lines, for the height of two at whatever size text is drawn. */
const TWO_LINES = '\u00a0\n\u00a0'

const monthOf = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), 1)
const noonOf = (day: string): Date => new Date(day + 'T12:00:00')

/** How a month is laid out: its days, the blanks before them, its weeks. */
function layoutOf(month: Date): {
  days: number
  blanks: number
  weeks: number
} {
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const blanks = blanksBefore(month.getDay())
  return { days, blanks, weeks: Math.ceil((blanks + days) / 7) }
}

/** Two calendar taps select an inclusive range, including a single day. */
export function DateRangePicker({
  initial,
  now = new Date(),
  singleDay = false,
  singleDayLayout = singleDay,
  seasons = false,
  animated = false,
  children,
  other = [],
  onChoose,
  onCancel
}: DateRangePickerProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  const anchor = initial == null ? now : noonOf(initial.startsOn)
  const [month, setMonth] = useState(() => monthOf(anchor))
  const [start, setStart] = useState<string | undefined>(initial?.startsOn)
  const [rangeEnd, setEnd] = useState<string | undefined>(initial?.endsOn)
  /** The year whose four seasons are offered. */
  const [year, setYear] = useState(() => anchor.getFullYear())
  /** The year on the wheel, while the year step is in the calendar's place. */
  const [wheelYear, setWheelYear] = useState<number | null>(null)
  // Each opening's own wheel: one still leaving stands where it was turned.
  const [opening, setOpening] = useState(0)
  const end = singleDay ? start : rangeEnd
  const shownEnd = singleDayLayout ? start : rangeEnd
  // The title's words cross-fade as the choice turns between a range and a
  // day, but with Reduce Motion on they change in place: its host fades the
  // whole calendar.
  const titled = useRef({ single: singleDayLayout, swaps: 0 })
  if (titled.current.single !== singleDayLayout)
    titled.current = {
      single: singleDayLayout,
      swaps: titled.current.swaps + (reduced ? 0 : 1)
    }
  const { days, blanks, weeks } = layoutOf(month)
  const [monthRoom] = useState(monthWordsEach)
  // With Reduce Motion, what takes the dialog to another height (a month of
  // one more week or one less, the year step) is changed while faded out.
  const { style: seen, through } = useFadeThrough()
  const showMonth = (next: Date): void => {
    through(animated && layoutOf(next).weeks !== weeks, () => {
      setMonth(next)
    })
  }
  /** The month so many on from the one on show, or about to be. */
  const turnMonth = (by: number): void => {
    const next = new Date(month.getFullYear(), month.getMonth() + by, 1)
    through(animated && layoutOf(next).weeks !== weeks, () => {
      setMonth(at => new Date(at.getFullYear(), at.getMonth() + by, 1))
    })
  }
  const showWheel = (at: number | null): void => {
    through(animated, () => {
      if (at != null) setOpening(count => count + 1)
      setWheelYear(at)
    })
  }
  const choose = (day: string): void => {
    if (singleDay || start == null || end != null || day < start) {
      setStart(day)
      setEnd(undefined)
    } else setEnd(day)
  }
  const preset = presetOf(start ?? null, end ?? null)
  const season = preset?.year === year ? preset.season : undefined
  const chooseSeason = (ofYear: number, name: SeasonName): void => {
    const { startsOn, endsOn } = presetFrame(ofYear, name)
    setStart(startsOn)
    setEnd(endsOn)
    showMonth(monthOf(noonOf(startsOn)))
  }
  const yearStep = wheelYear != null && (
    <View style={styles.yearStep}>
      <Text accessibilityRole="header" style={styles.yearTitle}>
        Year
      </Text>
      <Wheel
        key={opening}
        label="Year"
        labelHidden
        testID="time-frame-year"
        options={timeFrameYears(year, now.getFullYear())}
        value={wheelYear}
        onChange={next => {
          // The wheel says where it came to rest a moment late, perhaps once
          // Done or Cancel has the step leaving: that is not a way back in.
          setWheelYear(at => (at == null ? null : next))
        }}
      />
      <Button
        label="Done"
        onPress={() => {
          setYear(wheelYear)
          if (season != null) chooseSeason(wheelYear, season)
          showWheel(null)
        }}
      />
      <CancelAction
        onPress={() => {
          showWheel(null)
        }}
      />
    </View>
  )
  if (!animated && wheelYear != null) return <>{yearStep}</>

  const words = singleDayLayout
    ? 'Choose the day'
    : shownEnd == null
      ? start == null
        ? 'Choose the first day'
        : 'Choose the last day'
      : formatDateRange(start!, shownEnd)
  const title = <Text style={styles.title}>{words}</Text>
  const monthWords = month.toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric'
  })
  const dayCell = (number: number): React.ReactElement => {
    const day = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}-${String(number).padStart(2, '0')}`
    const selected =
      day === start ||
      day === end ||
      (start != null && end != null && day > start && day < end)
    const starts = day === start
    const ends = day === end || (day === start && end == null)
    return (
      <Pressable
        key={day}
        accessibilityRole="button"
        accessibilityLabel={day}
        accessibilityState={{ selected }}
        onPress={() => {
          choose(day)
        }}
        style={[
          styles.day,
          !animated && [
            selected && styles.selected,
            starts && styles.rangeStart,
            ends && styles.rangeEnd
          ]
        ]}
      >
        <Text
          style={[styles.dayText, !animated && selected && styles.selectedText]}
        >
          {number}
        </Text>
        {animated && (
          <DayFill
            day={day}
            number={number}
            shape={
              !selected
                ? 'none'
                : starts && ends
                  ? 'alone'
                  : starts
                    ? 'start'
                    : ends
                      ? 'end'
                      : 'middle'
            }
          />
        )}
      </Pressable>
    )
  }
  // A row to a week, its height its own days': the phones lay a wrapping row's
  // lines closer than its square days are tall.
  const grid = (
    <View style={styles.grid}>
      <View style={styles.week}>
        {WEEKDAY_LETTERS.map(day => (
          <Text key={day} style={styles.weekday}>
            {day}
          </Text>
        ))}
      </View>
      {Array.from({ length: weeks }, (_, week) => (
        <View key={week} style={styles.week}>
          {Array.from({ length: 7 }, (_, column) => {
            const number = week * 7 + column - blanks + 1
            return number < 1 || number > days ? (
              <View key={`blank-${column}`} style={styles.day} />
            ) : (
              dayCell(number)
            )
          })}
        </View>
      ))}
    </View>
  )
  const above = (
    <>
      {children}
      {seasons && (
        <View testID="time-frame-presets" style={styles.presets}>
          <View style={styles.year}>
            <PillButton
              label={String(year)}
              accessibilityLabel={`Year ${year}`}
              selected={false}
              onPress={() => {
                showWheel(year)
              }}
            />
          </View>
          <RadioRows
            label="Season"
            choices={seasonRows(year)}
            value={season}
            onChoose={name => {
              chooseSeason(year, name)
            }}
          />
        </View>
      )}
      <InPlaceFade id={animated ? words : String(titled.current.swaps)}>
        {title}
      </InPlaceFade>
      <View style={styles.controls}>
        <Button
          label="Previous"
          accessibilityLabel="Previous month"
          compact
          kind="secondary"
          onPress={() => {
            turnMonth(-1)
          }}
        />
        {animated ? (
          <View style={styles.monthBox}>
            <Text
              testID="month-room"
              aria-hidden
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.month, styles.monthRoom]}
            >
              {monthRoom}
            </Text>
            <InPlaceFade id={monthWords}>
              <View style={styles.monthLines}>
                <Text
                  aria-hidden
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={[styles.month, styles.monthCentred, styles.unseen]}
                >
                  {TWO_LINES}
                </Text>
                <View style={styles.monthOver}>
                  <Text style={[styles.month, styles.monthCentred]}>
                    {monthWords}
                  </Text>
                </View>
              </View>
            </InPlaceFade>
          </View>
        ) : (
          <Text style={styles.month}>{monthWords}</Text>
        )}
        <Button
          label="Next"
          accessibilityLabel="Next month"
          compact
          kind="secondary"
          onPress={() => {
            turnMonth(1)
          }}
        />
      </View>
    </>
  )
  const lastDayLine = (
    <Text style={styles.hint}>Both the first and last day are included.</Text>
  )
  const below = (
    <>
      {animated || reduced ? (
        !singleDayLayout && lastDayLine
      ) : (
        <Reveal gentle shown={!singleDayLayout} gapBefore={theme.rem(1)}>
          {lastDayLine}
        </Reveal>
      )}
      <Button
        label="Use this range"
        disabled={start == null || end == null}
        onPress={() => {
          if (start != null && end != null)
            onChoose({ startsOn: start, endsOn: end })
        }}
      />
      {other.map(({ label, onPress, needsStart = false }) => (
        <Button
          key={label}
          label={label}
          kind="secondary"
          disabled={needsStart && start == null}
          onPress={() => {
            onPress(start)
          }}
        />
      ))}
      <CancelAction label="Cancel" onPress={onCancel} />
    </>
  )
  if (!animated)
    return (
      <View style={styles.calendar}>
        {above}
        {grid}
        {below}
      </View>
    )
  const calendar = (
    <View style={styles.calendar}>
      <View style={styles.part}>{above}</View>
      <Reveal resizes testID="calendar-month">
        <InPlaceFade id={monthWords}>{grid}</InPlaceFade>
      </Reveal>
      <View style={styles.part}>{below}</View>
    </View>
  )
  return (
    <Animated.View style={[styles.steps, seen]}>
      {reduced ? (
        // Each in the other's place while both are faded out.
        wheelYear == null ? (
          calendar
        ) : (
          yearStep
        )
      ) : (
        <>
          <Reveal gentle shown={wheelYear == null}>
            {calendar}
          </Reveal>
          <Reveal gentle shown={wheelYear != null}>
            {yearStep}
          </Reveal>
        </>
      )}
    </Animated.View>
  )
}

/**
 * A chosen day's fill with its white number, over the plain one. Each shape is
 * a copy of its own, so a day that stays chosen fades from its old shape to
 * its new one. A day not chosen since its month was drawn mounts nothing; one
 * chosen as the month is drawn stands at once.
 */
const DayFill = React.memo(function DayFill({
  day,
  number,
  shape
}: {
  day: string
  number: number
  shape: 'alone' | 'start' | 'middle' | 'end' | 'none'
}): React.ReactElement | null {
  const styles = getStyles(useTheme())
  const [stood] = useState(shape !== 'none')
  const [filled, setFilled] = useState(stood)
  if (shape !== 'none' && !filled) setFilled(true)
  if (shape === 'none' && !filled) return null
  return (
    <View
      testID={`day-fill-${day}`}
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.fill}
    >
      <InPlaceFade id={shape} appear={!stood}>
        {shape !== 'none' && (
          <View
            style={[
              styles.filled,
              styles.selected,
              (shape === 'alone' || shape === 'start') && styles.rangeStart,
              (shape === 'alone' || shape === 'end') && styles.rangeEnd
            ]}
          >
            <Text style={[styles.dayText, styles.selectedText]}>{number}</Text>
          </View>
        )}
      </InPlaceFade>
    </View>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  calendar: {
    gap: theme.rem(1),
    maxWidth: 420,
    width: '100%' as const,
    alignSelf: 'center' as const
  },
  steps: { width: '100%' as const },
  // The calendar above its grid, and below it.
  part: { gap: theme.rem(1) },
  presets: { gap: theme.rem(0.5) },
  year: { alignItems: 'center' as const },
  yearStep: { gap: theme.rem(0.75), alignItems: 'stretch' as const },
  yearTitle: {
    color: theme.primaryTextColor,
    fontSize: theme.rem(1.125),
    fontFamily: theme.semiBoldTextFont
  },
  controls: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    flexWrap: 'wrap' as const,
    gap: theme.rem(0.5)
  },
  month: { fontSize: theme.rem(1), color: theme.primaryTextColor },
  // All the room between Previous and Next, and never less than the widest
  // word: a name too long for one line breaks between its words.
  monthBox: { flexGrow: 1, flexShrink: 0 },
  // As wide as its words, taking no height and never seen.
  monthRoom: { height: 0, opacity: 0, overflow: 'hidden' as const },
  unseen: { opacity: 0 },
  // As tall as two lines at any text size, whichever a month takes, in the
  // height the buttons beside it have.
  monthLines: { marginVertical: -theme.rem(0.125) },
  // Over those lines, adding no width of its own to the box.
  monthOver: {
    position: 'absolute' as const,
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    justifyContent: 'center' as const
  },
  monthCentred: {
    textAlign: 'center' as const,
    lineHeight: theme.rem(1.25)
  },
  title: {
    fontSize: theme.rem(1.25),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  grid: { width: '100%' as const },
  week: { flexDirection: 'row' as const, alignItems: 'flex-start' as const },
  weekday: {
    width: '14.285714%' as const,
    textAlign: 'center' as const,
    color: theme.secondaryTextColor,
    padding: theme.rem(0.25)
  },
  day: {
    width: '14.285714%' as const,
    aspectRatio: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginVertical: theme.rem(0.125)
  },
  fill: {
    position: 'absolute' as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    pointerEvents: 'none' as const
  },
  filled: {
    width: '100%' as const,
    aspectRatio: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const
  },
  selected: {
    backgroundColor: '#1769d2'
  },
  rangeStart: {
    borderTopLeftRadius: theme.radiusPill,
    borderBottomLeftRadius: theme.radiusPill
  },
  rangeEnd: {
    borderTopRightRadius: theme.radiusPill,
    borderBottomRightRadius: theme.radiusPill
  },
  selectedText: { color: '#ffffff' },
  dayText: { fontSize: theme.rem(1), color: theme.primaryTextColor },
  hint: { fontSize: theme.rem(0.875), color: theme.secondaryTextColor }
}))
