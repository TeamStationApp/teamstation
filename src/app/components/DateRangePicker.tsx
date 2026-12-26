import React, { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'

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
import { EasedChoice } from './EasedChoice'
import { EasedSwap } from './EasedSwap'
import { useEasedToggle } from './easedToggle'
import { Expanding } from './Expanding'
import { InPlaceFade } from './InPlaceFade'
import { PillButton, PillFace } from './PillTabs'
import { Reveal } from './Reveal'
import { StateCrossFade } from './StateCrossFade'
import { MOVE_MS, REDUCED_MS, useStateMotion } from './stateMotion'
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
  /**
   * Eases what a choice changes (`ui-state-animation`): the year step, the
   * month, the title, the days and the seasons, and with them the height of
   * the dialog that holds it. Left out, it draws each at once.
   */
  eased?: boolean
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
  onCancel,
  eased = false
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
    SeasonPillProps,
    'eased' | 'accessibilityLabel' | 'selected' | 'onPress'
  > => ({
    eased,
    accessibilityLabel: `${name} ${year}`,
    selected: season === name,
    onPress: () => {
      chooseSeason(year, name)
    }
  })
  const title = singleDayLayout
    ? 'Choose the day'
    : shownEnd == null
      ? start == null
        ? 'Choose the first day'
        : 'Choose the last day'
      : formatDateRange(start!, shownEnd)
  const monthName = month.toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric'
  })
  const grid = (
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
        const starts = day === start
        const ends = day === end || (day === start && end == null)
        const press = (): void => {
          choose(day)
        }
        if (eased)
          return (
            <EasedDay
              key={day}
              day={day}
              label={String(index + 1)}
              selected={selected}
              starts={starts}
              ends={ends}
              onPress={press}
            />
          )
        return (
          <Pressable
            key={day}
            accessibilityRole="button"
            accessibilityLabel={day}
            accessibilityState={{ selected }}
            onPress={press}
            style={[
              styles.day,
              selected && styles.selected,
              starts && styles.rangeStart,
              ends && styles.rangeEnd
            ]}
          >
            <Text style={[styles.dayText, selected && styles.selectedText]}>
              {index + 1}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
  const monthKey = `${month.getFullYear()}-${month.getMonth()}`
  const yearStep = wheelYear != null && (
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
  if (!eased && yearStep !== false) return yearStep
  const lastDayLine = (
    <Text style={styles.hint}>Both the first and last day are included.</Text>
  )
  const calendar = (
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
              <SeasonPill label="Winter" {...seasonProps('Winter')} />
            </View>
            <View style={styles.season}>
              <SeasonPill label="Spring" {...seasonProps('Spring')} />
            </View>
          </View>
          <View style={styles.seasonRow}>
            <View style={styles.season}>
              <SeasonPill label="Summer" {...seasonProps('Summer')} />
            </View>
            <View style={styles.season}>
              <SeasonPill label="Fall" {...seasonProps('Fall')} />
            </View>
          </View>
        </View>
      )}
      {eased ? (
        <EasedSwap id={title}>
          <Text style={styles.title}>{title}</Text>
        </EasedSwap>
      ) : (
        <InPlaceFade id={String(titled.current.swaps)}>
          <Text style={styles.title}>{title}</Text>
        </InPlaceFade>
      )}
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
        {eased ? (
          // Across the free width: the buttons beside it stay where they are.
          <StateCrossFade id={monthKey} style={styles.monthRoom}>
            <Text style={[styles.month, styles.monthCentred]}>{monthName}</Text>
          </StateCrossFade>
        ) : (
          <Text style={styles.month}>{monthName}</Text>
        )}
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
      {eased ? <EasedSwap id={monthKey}>{grid}</EasedSwap> : grid}
      {reduced ? (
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
    </View>
  )
  if (!eased) return calendar
  return (
    <EasedSteps id={yearStep === false ? 'calendar' : 'year'}>
      {yearStep === false ? calendar : yearStep}
    </EasedSteps>
  )
}

/**
 * The calendar and the year step, one in the other's place: they cross-fade
 * as the height goes from one's to the other's, clipped meanwhile.
 */
function EasedSteps({
  id,
  children
}: {
  id: string
  children: React.ReactNode
}): React.ReactElement {
  const { reducedMotion } = useStateMotion()
  return (
    <Expanding
      open
      resize
      ms={reducedMotion ? REDUCED_MS : MOVE_MS}
      style={{ overflow: 'hidden' }}
    >
      <StateCrossFade id={id}>{children}</StateCrossFade>
    </Expanding>
  )
}

/** Half a day's height and more: its end is as round as a pill's. */
const END_RADIUS = 32

/** A day whose fill, number and rounded ends ease as the range changes. */
function EasedDay({
  day,
  label,
  selected,
  starts,
  ends,
  onPress
}: {
  day: string
  label: string
  selected: boolean
  /** Whether it is the range's first day, and its last. */
  starts: boolean
  ends: boolean
  onPress: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const first = useEasedToggle(starts)
  const last = useEasedToggle(ends)
  const rounded = useAnimatedStyle(() => ({
    borderTopLeftRadius: first.value * END_RADIUS,
    borderBottomLeftRadius: first.value * END_RADIUS,
    borderTopRightRadius: last.value * END_RADIUS,
    borderBottomRightRadius: last.value * END_RADIUS
  }))
  return (
    <EasedChoice
      accessibilityRole="button"
      accessibilityLabel={day}
      accessibilityState={{ selected }}
      onPress={onPress}
      on={selected}
      fill={['transparent', RANGE_COLOR]}
      ink={[theme.primaryTextColor, RANGE_TEXT_COLOR]}
      label={label}
      labelStyle={styles.dayText}
      style={[styles.day, rounded]}
    />
  )
}

interface SeasonPillProps {
  eased: boolean
  label: SeasonName
  accessibilityLabel: string
  selected: boolean
  onPress: () => void
}

/** A tab: the one season chosen reads as selected. */
function SeasonPill({ eased, ...season }: SeasonPillProps): React.ReactElement {
  return eased ? (
    <EasedSeason {...season} />
  ) : (
    <PillButton {...season} role="tab" />
  )
}

/**
 * A season's `PillButton`, whose chosen look fades in over its plain one: the
 * same target, the same pressed look, and one label for a screen reader.
 */
function EasedSeason({
  label,
  accessibilityLabel,
  selected,
  onPress
}: Omit<SeasonPillProps, 'eased'>): React.ReactElement {
  const styles = getStyles(useTheme())
  const chosen = useEasedToggle(selected)
  const plain = useAnimatedStyle(() => ({ opacity: 1 - chosen.value }))
  const over = useAnimatedStyle(() => ({ opacity: chosen.value }))
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected, disabled: false }}
      aria-selected={selected}
      onPress={onPress}
      style={({ pressed }) => [
        styles.seasonTarget,
        pressed && !selected && styles.seasonPressed
      ]}
    >
      <Animated.View style={plain}>
        <PillFace label={label} selected={false} />
      </Animated.View>
      <Animated.View
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.seasonChosen, over]}
      >
        <PillFace label={label} />
      </Animated.View>
    </Pressable>
  )
}

const RANGE_COLOR = '#1769d2'
const RANGE_TEXT_COLOR = '#ffffff'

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
  // `PillButton`'s target.
  seasonTarget: {
    minHeight: theme.rem(3),
    justifyContent: 'center' as const
  },
  seasonPressed: { opacity: 0.85 },
  seasonChosen: {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'center' as const,
    pointerEvents: 'none' as const
  },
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
  monthRoom: { flex: 1 },
  monthCentred: { textAlign: 'center' as const },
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
    backgroundColor: RANGE_COLOR
  },
  rangeStart: {
    borderTopLeftRadius: theme.radiusPill,
    borderBottomLeftRadius: theme.radiusPill
  },
  rangeEnd: {
    borderTopRightRadius: theme.radiusPill,
    borderBottomRightRadius: theme.radiusPill
  },
  selectedText: { color: RANGE_TEXT_COLOR },
  dayText: { fontSize: theme.rem(1), color: theme.primaryTextColor },
  hint: { fontSize: theme.rem(0.875), color: theme.secondaryTextColor }
}))
