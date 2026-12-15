import React, { useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'

import {
  BLACKOUT_STEP_MINUTES,
  type TimedBlackout,
  unionTimedBlackouts
} from '../../common/blackouts'
import { monthDay } from '../../common/calendarDates'
import { clockLabel } from '../../common/clockText'
import {
  blackoutRanges,
  type DateRange,
  MAX_BLACKOUT_DAYS,
  rangeDates
} from '../../common/venues'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ActionList, ActionRow } from './ActionRow'
import { Button } from './Button'
import { DangerText } from './DangerText'
import { DateRangePicker } from './DateRangePicker'
import { Modal } from './Modal'
import { PickerDialog } from './PickerDialog'
import { RadioMark } from './RadioMark'
import { settingRowStyles } from './settings/settingRowStyles'
import { SettingToggleRow } from './settings/SettingToggleRow'

/** "2027-07-04" as "Sunday, July 4, 2027". */
export function dateLabel(date: string): string {
  return new Intl.DateTimeFormat('en', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  }).format(new Date(`${date}T12:00:00Z`))
}

/**
 * How a range of blackout days reads: "Dec 20 – Jan 2 · 14 days", or
 * "Apr 10" for one day, with its year, or years, beside it.
 */
export function blackoutRangeLabel({ from, to }: DateRange): {
  title: string
  detail: string
  spoken: string
} {
  if (from === to)
    return {
      title: monthDay(from),
      detail: from.slice(0, 4),
      spoken: dateLabel(from)
    }
  const days = rangeDates(from, to).length
  return {
    title: `${monthDay(from)} – ${monthDay(to)} · ${days} days`,
    detail:
      from.slice(0, 4) === to.slice(0, 4)
        ? from.slice(0, 4)
        : `${from.slice(0, 4)} – ${to.slice(0, 4)}`,
    spoken: `${dateLabel(from)} – ${dateLabel(to)}`
  }
}

/**
 * Whole-day ranges and partial closures in calendar order. Memoized: a host
 * drawing for something else, with the same lists and removes, draws no row.
 */
export const BlackoutRangeList = React.memo(function BlackoutRangeList({
  dates,
  timedValue = [],
  onRemove,
  onRemoveTimed
}: {
  dates: readonly string[]
  timedValue?: TimedBlackout[]
  onRemove?: (range: DateRange) => void
  onRemoveTimed?: (span: TimedBlackout) => void
}): React.ReactElement {
  const rows = [
    ...blackoutRanges(dates).map(range => ({
      key: range.from,
      ...blackoutRangeLabel(range),
      handleRemove: onRemove?.bind(null, range)
    })),
    ...timedValue.map(span => {
      const times = `${clockLabel(span.start)} – ${clockLabel(span.end)}`
      return {
        key: `${span.date}/${span.start}/${span.end}`,
        title: `${monthDay(span.date)}, ${times}`,
        detail: span.date.slice(0, 4),
        spoken: `${dateLabel(span.date)}, ${times}`,
        handleRemove: onRemoveTimed?.bind(null, span)
      }
    })
  ].sort((a, b) => a.key.localeCompare(b.key))
  return (
    <ActionList bounded>
      {rows.map(row => (
        <ActionRow
          key={row.key}
          title={row.title}
          detail={row.detail}
          end={
            row.handleRemove != null && (
              <DangerText
                label="Remove"
                accessibilityLabel={`Remove blackout ${row.spoken}`}
                onPress={row.handleRemove}
              />
            )
          }
        />
      ))}
    </ActionList>
  )
})

/** Blackout times are local wall times. Midnight closes the day at 24:00. */
const halfHours = Array.from(
  { length: (24 * 60) / BLACKOUT_STEP_MINUTES + 1 },
  (_, index) => {
    const minutes = index * BLACKOUT_STEP_MINUTES
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  }
)

function BlackoutTimeRow({
  which,
  time,
  options,
  onChoose
}: {
  which: 'Start' | 'End'
  time: string
  options: string[]
  onChoose: (time: string) => void
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const theme = useTheme()
  const styles = getStyles(theme)
  const row = settingRowStyles(theme)
  const insets = useInsets()
  const close = (): void => {
    setOpen(false)
  }
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Blackout ${which.toLowerCase()} time`}
        style={row.row}
        onPress={() => {
          setOpen(true)
        }}
      >
        <Text style={[row.title, row.text]}>{which} time</Text>
        <Text style={styles.time}>{clockLabel(time)}</Text>
      </Pressable>
      {open && (
        <Modal
          visible
          animationType="slide"
          presentationStyle="fullScreen"
          onRequestClose={close}
        >
          <View
            style={[
              styles.scene,
              { paddingTop: insets.top, paddingBottom: insets.bottom }
            ]}
          >
            <View style={row.row}>
              <Text accessibilityRole="header" style={[row.title, row.text]}>
                {which} time
              </Text>
              <Button
                label="Cancel"
                accessibilityLabel="Cancel blackout time"
                kind="text"
                textColor={theme.dangerColor}
                onPress={close}
              />
            </View>
            <ScrollView>
              {options.map(option => (
                <Pressable
                  key={option}
                  accessibilityRole="button"
                  accessibilityLabel={clockLabel(option)}
                  accessibilityState={{ selected: option === time }}
                  style={[row.row, styles.option]}
                  onPress={() => {
                    onChoose(option)
                    close()
                  }}
                >
                  <Text style={[row.title, row.text]}>
                    {clockLabel(option)}
                  </Text>
                  <RadioMark on={option === time} />
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </Modal>
      )}
    </>
  )
}

/** An editor's timed blackouts when its host has none: one list, kept. */
const NO_SPANS: TimedBlackout[] = []

/**
 * Blackout days, kept as a list of dates and shown as ranges: each range
 * removable as a whole, and a calendar that adds a range, or one day, at a
 * time. Ranges that touch or overlap join into one.
 */
export function BlackoutDatesEditor({
  value,
  onChange,
  timedValue = NO_SPANS,
  onTimedChange,
  disabled = false,
  empty = 'No blackout days.',
  today
}: {
  value: string[]
  onChange: (dates: string[]) => void
  timedValue?: TimedBlackout[]
  onTimedChange?: (spans: TimedBlackout[]) => void
  disabled?: boolean
  empty?: string
  /** Where the calendar opens; today when left out. */
  today?: string
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [adding, setAdding] = useState(false)
  const [allDay, setAllDay] = useState(true)
  const [start, setStart] = useState('09:00')
  const [end, setEnd] = useState('17:00')
  const [error, setError] = useState('')
  // The list's removes are kept for the editor's life, so the list draws only
  // for its lists; each acts on the lists as they were last drawn.
  const steps = {
    removeRange: ({ from, to }: DateRange): void => {
      setError('')
      onChange(value.filter(date => date < from || date > to))
    },
    removeSpan: (span: TimedBlackout): void => {
      setError('')
      onTimedChange?.(timedValue.filter(item => item !== span))
    }
  }
  const latest = useRef(steps)
  latest.current = steps
  const [removes] = useState(() => ({
    range: (range: DateRange): void => {
      latest.current.removeRange(range)
    },
    span: (span: TimedBlackout): void => {
      latest.current.removeSpan(span)
    }
  }))
  return (
    <View style={styles.list}>
      {value.length === 0 && timedValue.length === 0 ? (
        <Text style={styles.empty}>{empty}</Text>
      ) : (
        <BlackoutRangeList
          dates={value}
          timedValue={timedValue}
          onRemoveTimed={
            disabled || onTimedChange == null ? undefined : removes.span
          }
          onRemove={disabled ? undefined : removes.range}
        />
      )}
      {error !== '' && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      {!disabled && (
        <Button
          label="Add blackout dates"
          kind="secondary"
          onPress={() => {
            setAllDay(true)
            setStart('09:00')
            setEnd('17:00')
            setAdding(true)
          }}
        />
      )}
      {adding && (
        <PickerDialog
          onClose={() => {
            setAdding(false)
          }}
        >
          <DateRangePicker
            singleDay={!allDay}
            now={today == null ? undefined : new Date(`${today}T12:00:00`)}
            onChoose={({ startsOn, endsOn }) => {
              setAdding(false)
              setError('')
              if (!allDay && onTimedChange != null) {
                const next = unionTimedBlackouts(timedValue, [
                  { date: startsOn, start, end }
                ])
                if (next.length > MAX_BLACKOUT_DAYS)
                  setError(
                    `Choose at most ${MAX_BLACKOUT_DAYS} timed blackouts.`
                  )
                else onTimedChange(next)
                return
              }
              const next = [
                ...new Set([...value, ...rangeDates(startsOn, endsOn)])
              ].sort()
              if (next.length > MAX_BLACKOUT_DAYS)
                setError(
                  `Blackouts can cover at most ${MAX_BLACKOUT_DAYS} days.`
                )
              else onChange(next)
            }}
            onCancel={() => {
              setAdding(false)
            }}
          >
            {onTimedChange != null && (
              <SettingToggleRow
                label="All day"
                value={allDay}
                onChange={setAllDay}
              />
            )}
            {!allDay && (
              <>
                <BlackoutTimeRow
                  which="Start"
                  time={start}
                  options={halfHours.slice(0, -1)}
                  onChoose={time => {
                    setStart(time)
                    if (time >= end)
                      setEnd(halfHours[halfHours.indexOf(time) + 1])
                  }}
                />
                <BlackoutTimeRow
                  which="End"
                  time={end}
                  options={halfHours.filter(time => time > start)}
                  onChoose={setEnd}
                />
              </>
            )}
          </DateRangePicker>
        </PickerDialog>
      )}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  scene: { flex: 1, backgroundColor: theme.backgroundColor },
  option: { borderBottomWidth: 1, borderBottomColor: theme.defaultBorderColor },
  time: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    color: theme.linkTextColor
  },
  list: { gap: theme.rem(0.75) },
  empty: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  }
}))
