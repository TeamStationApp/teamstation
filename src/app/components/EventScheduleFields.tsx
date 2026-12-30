import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  Platform,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import { LayoutAnimationConfig } from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import {
  changeEventSchedule,
  type EventScheduleDraft,
  eventScheduleValue
} from '../../common/eventSchedule'
import { nearestFiveMinutes, viewerTimezone } from '../../common/eventTime'
import timezones from '../../common/eventTimezones.json'
import type { CitySuggestion } from '../../common/locality'
import { useInsets } from '../platform/safeArea'
import { dismissKeyboard } from '../screens/SearchDock'
import {
  SEARCH_FIELD_GAP,
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from '../screens/SearchFieldDock'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { ButtonIcon } from './ButtonIcon'
import { blanksBefore, WEEKDAY_LETTERS } from './calendarWeek'
import { CancelAction } from './CancelAction'
import { Expanding } from './Expanding'
import { Fading, FadingReveal, FadingText } from './FadingText'
import { browserNavigator, isIosWebKit } from './iosWebKit'
import { useKeyboardControllerHeld } from './keyboardControllerOwner'
import { useKeptModal } from './Modal'
import { PickerDialog } from './PickerDialog'
import { PickerScene } from './PickerScene'
import { RadioMark } from './RadioMark'
import { Reveal, Settling, SettlingView, useLeaving } from './Reveal'
import { SEARCH_FIELD_HEIGHT, SearchField } from './SearchField'
import { StateCrossFade } from './StateCrossFade'
import { TextField } from './TextField'
import { Wheel } from './Wheel'

type CityClient = Pick<TeamStationClient, 'citySuggestions' | 'location'>

type DialogPicker = 'date' | 'time' | 'endDate' | 'endTime'
type Picker = DialogPicker | 'timezone'

/** How long typing pauses before cities are looked up. */
const SEARCH_PAUSE_MS = 500
/** The widest the time zones' column is drawn, in rem. */
const ZONE_COLUMN_REM = 36

const cityKey = (city: CitySuggestion): string => city.id

export function EventScheduleFields({
  client,
  value,
  onChange,
  disabled = false
}: {
  client?: CityClient
  value: EventScheduleDraft
  onChange: (value: EventScheduleDraft) => void
  disabled?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(0.75)
  // Each opening is one of its own (`opening`), so a picker opened again as
  // the last leaves starts anew.
  const openings = useRef(0)
  // It holds the value it opened on: a choice changes nothing in what leaves.
  const [dialog, setDialog] = useState<{
    picker: DialogPicker
    held: string
    opening: number
  }>()
  const [zoneAsked, setZoneAsked] = useState<{
    held: string
    saved?: string
    opening: number
  }>()
  const zones = useKeptModal(zoneAsked)
  const closeDialog = (): void => {
    setDialog(undefined)
  }
  const closeZones = (): void => {
    setZoneAsked(undefined)
  }
  const update = (change: Parameters<typeof changeEventSchedule>[1]): void => {
    onChange(changeEventSchedule(value, change))
  }
  const field = (
    key: Picker,
    label: string,
    text: string
  ): React.ReactElement => (
    <View style={styles.field}>
      <Text style={styles.label}>{label.toUpperCase()}</Text>
      <Pressable
        testID={`event-schedule-${key}`}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${text}`}
        disabled={disabled}
        onPress={() => {
          const opening = ++openings.current
          if (key === 'timezone')
            setZoneAsked({
              held: value.timezone,
              saved: value.savedTimezone,
              opening
            })
          else setDialog({ picker: key, held: value[key], opening })
        }}
        style={styles.fieldButton}
      >
        <FadingText style={styles.value}>{text}</FadingText>
        <ButtonIcon name="chevron_right" />
      </Pressable>
    </View>
  )
  const toggle = (label: string, action: () => void): React.ReactElement => (
    <Fading id={label}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={disabled}
        onPress={action}
        style={styles.link}
      >
        <Text style={styles.linkText}>{label}</Text>
      </Pressable>
    </Fading>
  )
  const pickerBody = (
    picker: DialogPicker,
    held: string
  ): React.ReactElement =>
    picker === 'date' || picker === 'endDate' ? (
      <CalendarPicker
        value={held}
        onChoose={date => {
          update({ [picker]: date })
          closeDialog()
        }}
        onCancel={closeDialog}
      />
    ) : (
      <TimePicker
        value={held}
        onChoose={(time, dayOffset) => {
          if (dayOffset === 0) update({ [picker]: time })
          else {
            const key = picker === 'time' ? 'date' : 'endDate'
            const date = new Date(`${value[key]}T12:00:00Z`)
            date.setUTCDate(date.getUTCDate() + dayOffset)
            update({
              [picker]: time,
              [key]: date.toISOString().slice(0, 10),
              ...(picker === 'endTime' ? { hasEndDate: true } : {})
            })
          }
          closeDialog()
        }}
        onCancel={closeDialog}
      />
    )
  let error = ''
  try {
    eventScheduleValue(value)
  } catch (caught) {
    error = caught instanceof Error ? caught.message : 'Choose a valid schedule'
  }
  return (
    <View style={styles.fields}>
      {field('date', 'Date', value.date)}
      <Reveal
        testID="event-schedule-end-date-row"
        shown={value.hasEndDate}
        gapBefore={gap}
      >
        {field('endDate', 'End date', value.endDate)}
      </Reveal>
      {toggle(value.hasEndDate ? 'Remove end date' : 'Set end date', () => {
        update({ hasEndDate: !value.hasEndDate })
      })}
      {field('time', 'Start time', displayClock(value.time))}
      <Reveal
        testID="event-schedule-end-time-row"
        shown={value.hasEndTime}
        gapBefore={gap}
      >
        {field('endTime', 'End time', displayClock(value.endTime))}
      </Reveal>
      {toggle(value.hasEndTime ? 'Remove end time' : 'Set end time', () => {
        update({ hasEndTime: !value.hasEndTime })
      })}
      <Reveal
        testID="event-schedule-hint"
        shown={!value.hasEndTime && !value.hasEndDate}
        gapBefore={gap}
      >
        <Text style={styles.hint}>Ends three hours after the start.</Text>
      </Reveal>
      {field('timezone', 'Time zone', value.timezone.replace(/_/g, ' '))}
      <FadingReveal
        testID="event-schedule-error"
        id={error}
        shown={error !== ''}
        gapBefore={gap}
      >
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      </FadingReveal>
      {zones.kept != null && (
        <TimezonePicker
          key={zones.kept.opening}
          visible={zones.visible}
          client={client}
          value={zones.kept.held}
          savedTimezone={zones.kept.saved}
          onChoose={timezone => {
            if (!zones.visible) return
            update({ timezone })
            closeZones()
          }}
          onCancel={closeZones}
          onDismiss={() => {
            zones.onDismiss()
          }}
        />
      )}
      {/* Kept drawn, it scales in and out; what it holds is made anew for
          each opening. */}
      <PickerDialog visible={dialog != null} onClose={closeDialog}>
        {dialog != null && (
          <React.Fragment key={dialog.opening}>
            {pickerBody(dialog.picker, dialog.held)}
          </React.Fragment>
        )}
      </PickerDialog>
    </View>
  )
}

function displayClock(time: string): string {
  const [hour, minute] = time.split(':').map(Number)
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
}
const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
]
/** As wide as "September" is drawn at the controls' text size. */
const LONGEST_MONTH_REM = 5.25

function civilMonthDate(year: number, month: number, day: number): Date {
  const date = new Date(0)
  date.setUTCFullYear(year, month, day)
  return date
}

/**
 * One day of a month. Memoized: a tap draws only the day chosen and the one it
 * leaves. Its highlight, which carries its number in white, lies over the
 * plain number and fades from the old day to the new; a day never chosen has
 * none to keep.
 */
const Day = React.memo(function Day({
  date,
  selected,
  disabled,
  onChoose
}: {
  date: string
  selected: boolean
  disabled: boolean
  onChoose: (date: string) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [stood] = useState(selected)
  const [marked, setMarked] = useState(selected)
  if (selected && !marked) setMarked(true)
  const number = String(Number(date.slice(8)))
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Choose ${date}`}
      accessibilityState={{ selected }}
      disabled={disabled}
      onPress={() => {
        onChoose(date)
      }}
      style={styles.day}
    >
      <Text style={styles.value}>{number}</Text>
      {marked && <DayMark number={number} on={selected} stands={stood} />}
    </Pressable>
  )
})

/** A chosen day's highlight, which fades in unless it `stands` from the first. */
function DayMark({
  number,
  on,
  stands
}: {
  number: string
  on: boolean
  stands: boolean
}): React.ReactElement {
  const styles = getStyles(useTheme())
  // Drawn first with nothing in it, so that what it shows next fades in.
  const [ready, setReady] = useState(stands)
  useLayoutEffect(() => {
    setReady(true)
  }, [])
  return (
    <Fading
      id={on && ready ? 'selected' : null}
      style={[styles.dayMark, styles.selected]}
    >
      <Text aria-hidden style={[styles.value, styles.selectedText]}>
        {number}
      </Text>
    </Fading>
  )
}

export function CalendarPicker({
  value,
  onChoose,
  onCancel,
  minYear = 1900,
  keepDayOnYearChange = false,
  other
}: {
  value: string
  minYear?: number
  keepDayOnYearChange?: boolean
  onChoose: (date: string) => void
  onCancel: () => void
  /** A choice other than a date, such as "No end date", above Cancel. */
  other?: { label: string; onPress: () => void }
}): React.ReactElement {
  const theme = useTheme()
  const { fontScale } = useWindowDimensions()
  const styles = getStyles(theme)
  const [yearText, setYearText] = useState(value.slice(0, 4))
  const [month, setMonth] = useState(Number(value.slice(5, 7)) - 1)
  const [choosingMonth, setChoosingMonth] = useState(false)
  const [selected, setSelected] = useState(value)
  const validYear =
    /^\d{4}$/.test(yearText) &&
    Number(yearText) >= minYear &&
    Number(yearText) <= 9999
  const year = validYear ? Number(yearText) : Number(value.slice(0, 4))
  const days = civilMonthDate(year, month + 1, 0).getUTCDate()
  const blanks = blanksBefore(civilMonthDate(year, month, 1).getUTCDay())
  const step = (delta: number): void => {
    const next = civilMonthDate(year, month + delta, 1)
    if (next.getUTCFullYear() < minYear || next.getUTCFullYear() > 9999) return
    setMonth(next.getUTCMonth())
    setYearText(String(next.getUTCFullYear()).padStart(4, '0'))
  }
  return (
    <View style={styles.fields}>
      <Text accessibilityRole="header" style={styles.title}>
        Choose date
      </Text>
      <View style={styles.calendarControls}>
        <Button
          label="Previous"
          accessibilityLabel="Previous month"
          compact
          kind="secondary"
          onPress={() => {
            step(-1)
          }}
        />
        <StateCrossFade
          id={String(month)}
          style={[
            styles.month,
            { minWidth: theme.rem(LONGEST_MONTH_REM) * Math.max(1, fontScale) }
          ]}
        >
          <Pressable
            testID="calendar-month"
            style={styles.monthName}
            accessibilityRole="button"
            accessibilityLabel={`Choose month: ${months[month]}`}
            onPress={() => {
              setChoosingMonth(held => !held)
            }}
          >
            <Text style={styles.value}>{months[month]}</Text>
          </Pressable>
        </StateCrossFade>
        <Button
          label="Next"
          accessibilityLabel="Next month"
          compact
          kind="secondary"
          style={styles.next}
          onPress={() => {
            step(1)
          }}
        />
      </View>
      <TextField
        label="Year"
        keyboardType="number-pad"
        value={yearText}
        onChangeText={text => {
          setYearText(text)
          if (
            !keepDayOnYearChange ||
            !/^\d{4}$/.test(text) ||
            Number(text) < minYear
          )
            return
          const lastDay = civilMonthDate(
            Number(text),
            month + 1,
            0
          ).getUTCDate()
          const day = Math.min(Number(selected.slice(8)), lastDay)
          setSelected(
            text +
              '-' +
              String(month + 1).padStart(2, '0') +
              '-' +
              String(day).padStart(2, '0')
          )
        }}
      />
      {/* The twelve months and a month's days cross-fade, one month into the
          next too, and what sits below follows their height. */}
      <Expanding testID="calendar-days" open resize>
        <StateCrossFade id={choosingMonth ? 'months' : `${year}-${month}`}>
          {choosingMonth ? (
            // Twelve choices in rows: a grid of plain cells, never pills.
            <View style={styles.months}>
              {months.map((name, index) => (
                <Pressable
                  key={name}
                  accessibilityRole="button"
                  accessibilityLabel={name}
                  aria-selected={index === month}
                  onPress={() => {
                    setMonth(index)
                    setChoosingMonth(false)
                  }}
                  style={({ pressed }) => [
                    styles.monthCell,
                    index === month && styles.selected,
                    pressed && index !== month && styles.cellPressed
                  ]}
                >
                  <Text
                    style={[
                      styles.monthText,
                      index === month && styles.selectedText
                    ]}
                  >
                    {name.slice(0, 3)}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : (
            // Its parts leave whole with the grid, not each by its own fade:
            // told to the grid's own native view, which one that only lays
            // out would not have.
            <LayoutAnimationConfig skipExiting>
              <View collapsable={false} style={styles.grid}>
                {WEEKDAY_LETTERS.map(name => (
                  <Text key={name} style={styles.weekday}>
                    {name}
                  </Text>
                ))}
                {Array.from({ length: blanks }, (_, index) => (
                  <View key={`blank-${index}`} style={styles.day} />
                ))}
                {Array.from({ length: days }, (_, index) => {
                  const date = `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`
                  return (
                    <Day
                      key={date}
                      date={date}
                      selected={date === selected}
                      disabled={!validYear}
                      onChoose={setSelected}
                    />
                  )
                })}
              </View>
            </LayoutAnimationConfig>
          )}
        </StateCrossFade>
      </Expanding>
      <Expanding
        testID="calendar-year-error"
        open={!validYear}
        gap={theme.rem(FIELD_GAP_REM)}
      >
        <Text accessibilityRole="alert" style={styles.error}>
          Enter a year from {String(minYear).padStart(4, '0')} to 9999.
        </Text>
      </Expanding>
      <Button
        label="Use date"
        disabled={!validYear}
        onPress={() => {
          onChoose(selected)
        }}
      />
      {other != null && (
        <Button
          label={other.label}
          kind="secondary"
          onPress={() => {
            other.onPress()
          }}
        />
      )}
      <CancelAction
        label="Cancel"
        accessibilityLabel="Cancel date picker"
        onPress={onCancel}
      />
    </View>
  )
}

export function TimePicker({
  value,
  minuteStep = 5,
  onChoose,
  onCancel
}: {
  value: string
  minuteStep?: 5 | 30
  onChoose: (time: string, dayOffset: number) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [hour, minute] = nearestFiveMinutes(value).split(':').map(Number)
  const [hours, setHours] = useState(hour % 12 === 0 ? 12 : hour % 12)
  const [minutes, setMinutes] = useState(minute - (minute % minuteStep))
  const [period, setPeriod] = useState(hour < 12 ? 0 : 1)
  const chosen = `${String((hours % 12) + period * 12).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
  const dayOffset =
    value.startsWith('23:') &&
    nearestFiveMinutes(value) === '00:00' &&
    chosen === '00:00'
      ? 1
      : 0
  return (
    <View style={styles.fields}>
      <Text accessibilityRole="header" style={styles.title}>
        Choose time
      </Text>
      {minuteStep === 5 &&
      Platform.OS === 'web' &&
      isIosWebKit(browserNavigator()) ? (
        <SafariTimeWheel
          time={chosen}
          onChange={([nextHours, nextMinutes, nextPeriod]) => {
            setHours(nextHours)
            setMinutes(nextMinutes)
            setPeriod(nextPeriod)
          }}
        />
      ) : (
        <View style={styles.wheels}>
          <Wheel
            label="Hour"
            format={option => String(option).padStart(2, '0')}
            testID="event-time-hour-wheel"
            rowTestID="event-time-hour"
            options={Array.from({ length: 12 }, (_, i) => i + 1)}
            value={hours}
            onChange={setHours}
          />
          <Wheel
            label="Minute"
            format={option => String(option).padStart(2, '0')}
            testID="event-time-minute-wheel"
            rowTestID="event-time-minute"
            options={Array.from(
              { length: 60 / minuteStep },
              (_, i) => i * minuteStep
            )}
            value={minutes}
            onChange={setMinutes}
          />
          <Wheel
            label="Period"
            format={option => (option === 0 ? 'AM' : 'PM')}
            testID="event-time-period-wheel"
            rowTestID="event-time-period"
            options={[0, 1]}
            value={period}
            onChange={setPeriod}
          />
        </View>
      )}
      <Text style={styles.hint}>
        {displayClock(chosen)}
        {dayOffset === 1 ? ' · Next day' : ''}
      </Text>
      <Button
        label="Use time"
        onPress={() => {
          onChoose(chosen, dayOffset)
        }}
      />
      <CancelAction
        label="Cancel"
        accessibilityLabel="Cancel time picker"
        onPress={onCancel}
      />
    </View>
  )
}

/**
 * The hour (1–12), the minute (a multiple of five) and the period (0 AM, 1
 * PM) of a 24-hour `HH:MM`, its minute rounded down to the five-minute step.
 * Rounding down keeps it on the same day. Undefined for anything else, as the
 * empty value Safari's Reset leaves.
 */
export function safariTime(raw: string): [number, number, number] | undefined {
  const match = /^(\d{2}):(\d{2})/.exec(raw)
  if (match == null) return undefined
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return undefined
  return [
    hour % 12 === 0 ? 12 : hour % 12,
    minute - (minute % 5),
    hour < 12 ? 0 : 1
  ]
}

/**
 * The time field an event came from. The phone's build has no DOM types, and
 * this is drawn only in a browser.
 */
const field = (event: { currentTarget: unknown }): { value: string } =>
  event.currentTarget as { value: string }

/**
 * The time pop-up in Safari on an iPhone or iPad: one time field, which
 * Safari presents as its own wheel of hour, minute and AM/PM. Safari offers
 * every minute; the time held is rounded down to five. Nothing is written into
 * the field while its wheel is open, which would turn the wheel under the
 * finger; the rounded time goes back into it once it closes.
 */
function SafariTimeWheel({
  time,
  onChange
}: {
  /** The held time, `HH:MM`. */
  time: string
  onChange: (time: [number, number, number]) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const pick = (raw: string): void => {
    const next = safariTime(raw)
    if (next != null) onChange(next)
  }
  return (
    <View style={styles.safariTime}>
      <input
        type="time"
        step={300}
        aria-label="Time"
        data-testid="event-time-input"
        defaultValue={time}
        // React's onChange hears every turn of Safari's wheel (`input`) and
        // its Reset (`change`).
        onChange={event => {
          pick(field(event).value)
        }}
        onBlur={event => {
          field(event).value = time
        }}
        // 16 px or more, or Safari zooms the page when the field takes focus.
        style={{
          height: 44,
          minWidth: theme.rem(9),
          boxSizing: 'border-box',
          border: `1px solid ${theme.defaultBorderColor}`,
          borderRadius: theme.rem(theme.radiusRem),
          background: theme.containerBackgroundColor,
          color: theme.primaryTextColor,
          fontFamily: theme.regularTextFont,
          fontSize: 16,
          textAlign: 'center'
        }}
      />
    </View>
  )
}

interface ZoneFormatters {
  /** Absent where the engine has no `shortOffset`, as older Hermes. */
  offset?: Intl.DateTimeFormat
  wall: Intl.DateTimeFormat
  time: Intl.DateTimeFormat
}
// One set per zone for as long as the app runs: the picker lists hundreds.
const zoneFormatters = new Map<string, ZoneFormatters | null>()
function formattersFor(zone: string): ZoneFormatters | null {
  if (zoneFormatters.has(zone)) return zoneFormatters.get(zone)!
  let made: ZoneFormatters | null
  try {
    let offset: Intl.DateTimeFormat | undefined
    try {
      offset = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        timeZoneName: 'shortOffset'
      })
    } catch {
      offset = undefined
    }
    made = {
      offset,
      wall: new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      }),
      time: new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hour: 'numeric',
        minute: '2-digit'
      })
    }
  } catch {
    made = null
  }
  zoneFormatters.set(zone, made)
  return made
}

/**
 * A zone's offset as `GMT-7` or `GMT+5:30`, worked out from its wall clock
 * when the engine cannot name it.
 */
export function offsetFromWallClock(
  wall: Intl.DateTimeFormat,
  now: Date
): string {
  const part = (type: string): number =>
    Number(wall.formatToParts(now).find(item => item.type === type)?.value)
  const local = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute')
  )
  const minutes = Math.round(
    (local - Math.floor(now.getTime() / 60_000) * 60_000) / 60_000
  )
  if (minutes === 0) return 'GMT'
  const sign = minutes < 0 ? '-' : '+'
  const hours = Math.floor(Math.abs(minutes) / 60)
  const rest = Math.abs(minutes) % 60
  return `GMT${sign}${hours}${rest === 0 ? '' : ':' + String(rest).padStart(2, '0')}`
}

/** A zone's offset from UTC and its time now: `GMT-7 · 2:15 PM now`. */
export function zoneDetail(zone: string, now = new Date()): string {
  const formatters = formattersFor(zone)
  if (formatters == null) return ''
  const offset =
    formatters.offset
      ?.formatToParts(now)
      .find(part => part.type === 'timeZoneName')?.value ??
    offsetFromWallClock(formatters.wall, now)
  return `${offset} · ${formatters.time.format(now)} now`
}

/**
 * The time zones that match, a row each. Memoized: up to 418 rows, which the
 * search's cities, spinner and errors come and go above without drawing.
 */
const ZoneRows = React.memo(function ZoneRows({
  zones,
  details,
  value,
  onChoose
}: {
  zones: readonly string[]
  details: ReadonlyMap<string, string>
  value: string
  onChoose: (zone: string) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <>
      {zones.map((zone, index) => (
        <Pressable
          key={zone}
          accessibilityRole="button"
          accessibilityLabel={`Use time zone ${zone}`}
          aria-selected={zone === value}
          onPress={() => {
            onChoose(zone)
          }}
          style={({ pressed }) => [
            styles.zoneRow,
            index > 0 && styles.zoneDivider,
            pressed && styles.cellPressed
          ]}
        >
          <View style={styles.zoneText}>
            <Text style={styles.zoneName} numberOfLines={1}>
              {zone.replace(/_/g, ' ')}
            </Text>
            <Text style={styles.hint} numberOfLines={1}>
              {details.get(zone)}
            </Text>
          </View>
          <RadioMark on={zone === value} />
        </Pressable>
      ))}
    </>
  )
})

/**
 * Chooses a time zone, or a city's. Hundreds of zones and a search, so it is
 * a scene of its own that slides up. The search is Search's own field: under
 * the title in a browser, docked at the bottom on a phone or tablet. Hidden,
 * it leaves the way it came.
 */
export function TimezonePicker({
  visible = true,
  client,
  value,
  savedTimezone,
  onChoose,
  onCancel,
  onDismiss
}: {
  visible?: boolean
  client?: CityClient
  value: string
  savedTimezone?: string
  onChoose: (zone: string) => void
  onCancel: () => void
  /** Once it has gone, where the platform says so (`useKeptModal`). */
  onDismiss?: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const window = useWindowDimensions()
  // On Android the keyboard controller must be on before the modal shows,
  // or the dock cannot ride the keyboard there.
  const keyboardHeld = useKeyboardControllerHeld()
  const [dockHeight, setDockHeight] = useState(SEARCH_FIELD_HEIGHT)
  const [query, setQuery] = useState('')
  const [cities, setCities] = useState<CitySuggestion[]>([])
  const cityRows = useLeaving(cities, cityKey)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [attribution, setAttribution] = useState('')
  const arrangement = useMemo(
    () => JSON.stringify([cities, loading, error, attribution]),
    [cities, loading, error, attribution]
  )
  const [retry, setRetry] = useState(0)
  // A retry asks at once: only typing waits for a pause.
  const retrying = useRef(false)
  const request = useRef(0)
  const selecting = useRef(false)
  const [session] = useState(() =>
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const n = Math.floor(Math.random() * 16)
      return (c === 'x' ? n : (n & 3) | 8).toString(16)
    })
  )
  const invalidate = (): void => {
    request.current++
    selecting.current = false
  }
  const chosen = useRef(onChoose)
  chosen.current = onChoose
  const chooseZone = useCallback((zone: string): void => {
    request.current++
    selecting.current = false
    chosen.current(zone)
  }, [])
  useEffect(() => {
    const id = ++request.current
    const atOnce = retrying.current
    retrying.current = false
    setCities([])
    setError('')
    setAttribution('')
    setLoading(client != null && query.trim().length >= 2)
    if (client == null || query.trim().length < 2) return
    const ask = (): void => {
      client
        .citySuggestions(query.trim(), session)
        .then(
          result => {
            if (request.current !== id) return
            setCities(result.suggestions)
            setAttribution(result.attribution)
          },
          () => {
            if (request.current === id)
              setError('City lookup is unavailable. Try again.')
          }
        )
        .finally(() => {
          if (request.current === id) setLoading(false)
        })
    }
    const timer = atOnce ? undefined : setTimeout(ask, SEARCH_PAUSE_MS)
    if (atOnce) ask()
    return () => {
      clearTimeout(timer)
      request.current++
    }
  }, [client, query, retry, session])
  useEffect(
    () => () => {
      request.current++
    },
    []
  )
  const chooseCity = async (city: CitySuggestion): Promise<void> => {
    if (client == null || selecting.current) return
    selecting.current = true
    const id = ++request.current
    setLoading(true)
    setError('')
    try {
      const location = await client.location(city.id, session)
      if (request.current !== id) return
      new Intl.DateTimeFormat('en', { timeZone: location.timezone }).format()
      chooseZone(location.timezone)
    } catch {
      if (request.current === id)
        setError('The city’s time zone could not load. Tap the city to retry.')
    } finally {
      if (request.current === id) {
        selecting.current = false
        setLoading(false)
      }
    }
  }

  let saved: string[] = []
  if (savedTimezone !== undefined) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: savedTimezone }).format()
      saved = [savedTimezone]
    } catch {
      // Invalid legacy metadata never becomes a selectable zone.
    }
  }
  const zones = useMemo(
    () => [
      ...new Set([viewerTimezone(), value, 'UTC', ...saved, ...timezones])
    ],
    // `saved` follows from `savedTimezone`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [value, savedTimezone]
  )
  // Each zone's line is worked out once while the picker is open, not on
  // every keystroke.
  const [openedAt] = useState(() => new Date())
  const details = useMemo(
    () => new Map(zones.map(zone => [zone, zoneDetail(zone, openedAt)])),
    [zones, openedAt]
  )
  const normalized = query.trim().toLowerCase().replace(/_/g, ' ')
  const matches = useMemo(
    () =>
      zones.filter(zone =>
        zone.toLowerCase().replace(/_/g, ' ').includes(normalized)
      ),
    [zones, normalized]
  )
  const top = searchFieldOnTop()
  const search = (
    <SearchField
      testID="timezone-search"
      label="Find time zone"
      placeholder="City or time zone"
      autoCapitalize="words"
      value={query}
      onChangeText={text => {
        invalidate()
        setCities([])
        setError('')
        setQuery(text)
      }}
    />
  )
  // The dock is as wide as the app's content, the scene's column narrower:
  // the field lines up with the rows.
  const dockSide =
    theme.rem(1) +
    Math.max(
      0,
      (Math.min(window.width, theme.rem(theme.maxContentWidthRem)) -
        theme.rem(ZONE_COLUMN_REM)) /
        2
    )
  if (!keyboardHeld) return <></>
  return (
    <PickerScene
      visible={visible}
      title="Choose time zone"
      cancelLabel="Cancel time zone picker"
      testID="timezone-picker"
      fills
      onDismiss={onDismiss}
      onClose={() => {
        invalidate()
        onCancel()
      }}
    >
      {top && <View style={styles.sceneSearch}>{search}</View>}
      <Settling arrangement={arrangement}>
        <ScrollView
          style={styles.zoneList}
          contentContainerStyle={[
            styles.zoneListContent,
            !top && styles.zonesAlone
          ]}
          keyboardShouldPersistTaps="handled"
          {...(top
            ? {}
            : {
                onScrollBeginDrag: dismissKeyboard,
                automaticallyAdjustKeyboardInsets: true
              })}
        >
          <Reveal testID="zone-loading" shown={loading}>
            <Text style={styles.hint}>Looking up city…</Text>
          </Reveal>
          <FadingReveal testID="zone-error" id={error} shown={error !== ''}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          </FadingReveal>
          <Reveal
            testID="zone-retry"
            shown={error !== '' && cities.length === 0}
          >
            <SettlingView>
              <Button
                label="Retry city search"
                kind="text"
                onPress={() => {
                  invalidate()
                  retrying.current = true
                  setRetry(n => n + 1)
                }}
              />
            </SettlingView>
          </Reveal>
          {cityRows.entries.map(({ key, item: city, shown, fresh }) => (
            <Reveal
              key={key}
              testID={`zone-city-${key}`}
              shown={shown}
              appear={fresh}
              onGone={() => {
                cityRows.gone(key)
              }}
            >
              <SettlingView>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Use city ${city.primary}, ${city.secondary}`}
                  style={styles.zoneRow}
                  onPress={async () => {
                    await chooseCity(city)
                  }}
                >
                  <View style={styles.zoneText}>
                    <Text style={styles.zoneName}>{city.primary}</Text>
                    <Text style={styles.hint}>{city.secondary}</Text>
                  </View>
                </Pressable>
              </SettlingView>
            </Reveal>
          ))}
          <FadingReveal
            testID="zone-attribution"
            id={attribution}
            shown={attribution !== ''}
          >
            <Text style={styles.hint}>{attribution}</Text>
          </FadingReveal>
          <SettlingView>
            <ZoneRows
              zones={matches}
              details={details}
              value={value}
              onChoose={chooseZone}
            />
          </SettlingView>
          <Reveal
            testID="zone-none"
            shown={
              matches.length === 0 &&
              cities.length === 0 &&
              !loading &&
              error === ''
            }
          >
            <Text style={styles.hint}>No matching cities or time zones</Text>
          </Reveal>
          {!top && (
            <SearchFieldClearance
              dockHeight={dockHeight}
              under={insets.bottom}
            />
          )}
        </ScrollView>
      </Settling>
      {!top && (
        <SearchFieldDock
          active={visible}
          bottom={insets.bottom + SEARCH_FIELD_GAP}
          side={{ left: dockSide, right: dockSide }}
          field={search}
          onHeight={setDockHeight}
        />
      )}
    </PickerScene>
  )
}

/** The space between a picker's fields, in rem. */
const FIELD_GAP_REM = 0.75

const getStyles = cacheStyles((theme: Theme) => ({
  fields: { gap: theme.rem(FIELD_GAP_REM) },
  field: { gap: theme.rem(0.375) },
  label: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    color: theme.secondaryTextColor
  },
  fieldButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    borderRadius: theme.rem(theme.radiusRem),
    padding: theme.rem(0.75),
    minHeight: 44
  },
  value: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  hint: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor
  },
  error: { fontFamily: theme.regularTextFont, color: theme.dangerColor },
  link: { alignSelf: 'flex-start', minHeight: 32, justifyContent: 'center' },
  linkText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.activeColor
  },
  title: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.25),
    color: theme.primaryTextColor
  },
  // Between the two buttons whatever its name's length: a month that gives way
  // to another fades where it stands. Never narrower than the longest name,
  // so one month to the next never changes which line a button is on.
  month: { flexGrow: 1, flexShrink: 1 },
  // At the end of its line, on one of its own too.
  next: { marginLeft: 'auto' as const },
  // With larger text, what does not fit beside the rest takes the next line:
  // the name never lies over a button, and no button leaves the dialog.
  calendarControls: {
    flexDirection: 'row',
    flexWrap: 'wrap' as const,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.rem(0.25)
  },
  monthName: { alignSelf: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  weekday: {
    width: '14.285714%',
    textAlign: 'center',
    color: theme.secondaryTextColor
  },
  day: {
    width: '14.285714%',
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.rem(0.5)
  },
  dayMark: {
    position: 'absolute',
    inset: 0,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.rem(0.5)
  },
  selected: { backgroundColor: theme.activeColor },
  selectedText: { color: '#ffffff' },
  months: { flexDirection: 'row', flexWrap: 'wrap' },
  monthCell: {
    width: '33.333333%',
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.rem(0.5)
  },
  monthText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  cellPressed: { backgroundColor: theme.highlightRowActiveBackground },
  zoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.75),
    minHeight: 56,
    paddingHorizontal: theme.rem(0.25),
    paddingVertical: theme.rem(0.5)
  },
  zoneDivider: {
    borderTopWidth: 1,
    borderTopColor: theme.defaultBorderColor
  },
  zoneText: { flex: 1, gap: theme.rem(0.125) },
  zoneName: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  wheels: { flexDirection: 'row', gap: theme.rem(0.5) },
  safariTime: { alignItems: 'center' as const },
  sceneSearch: {
    width: '100%',
    maxWidth: theme.rem(ZONE_COLUMN_REM),
    alignSelf: 'center',
    padding: theme.rem(1)
  },
  zoneList: { flex: 1 },
  zoneListContent: {
    width: '100%',
    maxWidth: theme.rem(ZONE_COLUMN_REM),
    alignSelf: 'center',
    paddingHorizontal: theme.rem(1),
    paddingBottom: theme.rem(1)
  },
  // With no field above them.
  zonesAlone: { paddingTop: theme.rem(0.5) }
}))
