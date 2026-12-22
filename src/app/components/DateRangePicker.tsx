import React, { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import {
  formatDateRange,
  presetFrame,
  presetOf,
  type SeasonName
} from '../../common/seasonTimeFrames'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { blanksBefore, WEEKDAY_LETTERS } from './calendarWeek'
import { CancelAction } from './CancelAction'
import { CrossFade } from './CrossFade'
import { useWordsAfterMove } from './Moved'
import { PillButton } from './PillTabs'
import { Reveal } from './Reveal'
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

const monthOf = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), 1)
const noonOf = (day: string): Date => new Date(day + 'T12:00:00')

/** Two calendar taps select an inclusive range, including a single day. */
export function DateRangePicker({
  initial,
  now = new Date(),
  singleDay = false,
  singleDayLayout = singleDay,
  seasons = false,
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
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const blanks = blanksBefore(month.getDay())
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
    setMonth(monthOf(noonOf(startsOn)))
  }
  /** A season pill's pressed state, selection and accessible name. */
  const seasonProps = (
    name: SeasonName
  ): Pick<
    React.ComponentProps<typeof PillButton>,
    'accessibilityLabel' | 'selected' | 'onPress' | 'role'
  > => ({
    // A tab: the one season chosen reads as selected.
    role: 'tab',
    accessibilityLabel: `${name} ${year}`,
    selected: season === name,
    onPress: () => {
      chooseSeason(year, name)
    }
  })
  if (wheelYear != null)
    return (
      <View style={styles.yearStep}>
        <Text accessibilityRole="header" style={styles.yearTitle}>
          Year
        </Text>
        <Wheel
          label="Year"
          labelHidden
          testID="time-frame-year"
          options={timeFrameYears(year, now.getFullYear())}
          value={wheelYear}
          onChange={setWheelYear}
        />
        <Button
          label="Done"
          onPress={() => {
            setYear(wheelYear)
            if (season != null) chooseSeason(wheelYear, season)
            setWheelYear(null)
          }}
        />
        <CancelAction
          onPress={() => {
            setWheelYear(null)
          }}
        />
      </View>
    )
  const lastDayLine = (
    <Text style={styles.hint}>Both the first and last day are included.</Text>
  )
  return (
    <View style={styles.calendar}>
      {children}
      {seasons && (
        <View testID="time-frame-presets" style={styles.presets}>
          <View style={styles.year}>
            <PillButton
              label={String(year)}
              accessibilityLabel={`Year ${year}`}
              selected={false}
              onPress={() => {
                setWheelYear(year)
              }}
            />
          </View>
          {/* Two by two: Winter and Spring, then Summer and Fall. */}
          <View style={styles.seasonRow}>
            <View style={styles.season}>
              <PillButton label="Winter" {...seasonProps('Winter')} />
            </View>
            <View style={styles.season}>
              <PillButton label="Spring" {...seasonProps('Spring')} />
            </View>
          </View>
          <View style={styles.seasonRow}>
            <View style={styles.season}>
              <PillButton label="Summer" {...seasonProps('Summer')} />
            </View>
            <View style={styles.season}>
              <PillButton label="Fall" {...seasonProps('Fall')} />
            </View>
          </View>
        </View>
      )}
      <CalendarTitle
        id={String(titled.current.swaps)}
        words={
          singleDayLayout
            ? 'Choose the day'
            : shownEnd == null
              ? start == null
                ? 'Choose the first day'
                : 'Choose the last day'
              : formatDateRange(start!, shownEnd)
        }
      />
      <View style={styles.controls}>
        <Button
          label="Previous"
          accessibilityLabel="Previous month"
          compact
          kind="secondary"
          onPress={() => {
            setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))
          }}
        />
        <Text style={styles.month}>
          {month.toLocaleDateString(undefined, {
            month: 'long',
            year: 'numeric'
          })}
        </Text>
        <Button
          label="Next"
          accessibilityLabel="Next month"
          compact
          kind="secondary"
          onPress={() => {
            setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))
          }}
        />
      </View>
      <View style={styles.grid}>
        {WEEKDAY_LETTERS.map(day => (
          <Text key={day} style={styles.weekday}>
            {day}
          </Text>
        ))}
        {Array.from({ length: blanks }, (_, index) => (
          <View key={`blank-${index}`} style={styles.day} />
        ))}
        {Array.from({ length: days }, (_, index) => {
          const day = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`
          const selected =
            day === start ||
            day === end ||
            (start != null && end != null && day > start && day < end)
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
                selected && styles.selected,
                day === start && styles.rangeStart,
                (day === end || (day === start && end == null)) &&
                  styles.rangeEnd
              ]}
            >
              <Text style={[styles.dayText, selected && styles.selectedText]}>
                {index + 1}
              </Text>
            </Pressable>
          )
        })}
      </View>
      {reduced ? (
        !singleDayLayout && lastDayLine
      ) : (
        <Reveal shown={!singleDayLayout} gapBefore={theme.rem(1)}>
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
    </View>
  )
}

/**
 * The words over the calendar, which cross-fade as `id` changes. The line that
 * comes or goes below moves the whole dialog in that same change.
 */
function CalendarTitle(props: {
  id: string
  words: string
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const id = useWordsAfterMove(props.id)
  const words = useWordsAfterMove(props.words)
  return (
    <CrossFade id={id}>
      <Text style={styles.title}>{words}</Text>
    </CrossFade>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  calendar: {
    gap: theme.rem(1),
    maxWidth: 420,
    width: '100%' as const,
    alignSelf: 'center' as const
  },
  presets: { gap: theme.rem(0.25) },
  // The year sits centred over the gap between the top two pills.
  year: { alignItems: 'center' as const },
  seasonRow: { flexDirection: 'row' as const, gap: theme.rem(0.75) },
  season: { flex: 1 },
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
  title: {
    fontSize: theme.rem(1.25),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  grid: { flexDirection: 'row' as const, flexWrap: 'wrap' as const },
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
