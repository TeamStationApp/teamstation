import React, { useLayoutEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import { daysBetween, monthDay } from '../../common/calendarDates'
import { addDays } from '../../common/fieldAvailability'
import { calendarDateText } from '../../common/groupCreation'
import { addWindowPeriod } from '../../common/seasonScheduling'
import {
  asWindowPeriods,
  LEGACY_WINDOW_START,
  type WindowPeriod
} from '../../common/windowPeriods'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ActionList, ActionRow } from './ActionRow'
import { dateLabel } from './BlackoutDatesEditor'
import { Button } from './Button'
import { DangerText } from './DangerText'
import { CalendarPicker } from './EventScheduleFields'
import { PickerDialog } from './PickerDialog'
import {
  WeekScheduleBlocks,
  type WeekScheduleBlocksProps
} from './WeekScheduleBlocks'

type Choosing = { index: number; end: 'from' | 'until' } | 'add'

/** Dated weekly availability shared by venues, fields and seasons. */
export function TimeWindowsEditor({
  value,
  onChange,
  disabled = false,
  readOnly = false,
  saving = false,
  scrollToKeyboard,
  today = calendarDateText(new Date())!,
  endDate,
  label = 'Time Windows',
  requireEnd = false
}: {
  value: WindowPeriod[]
  onChange: (windows: WindowPeriod[]) => void
  /**
   * Locks the date controls: Remove, Starts, Ends and Add. A save in flight
   * never locks the hours, which only `readOnly` does.
   */
  disabled?: boolean
  /** The hours can be read and not changed. */
  readOnly?: boolean
  /** The host's save of the hours is unanswered: marks each week busy. */
  saving?: boolean
  /** Scrolls the screen so a week's focused field clears the keyboard. */
  scrollToKeyboard?: WeekScheduleBlocksProps['scrollToKeyboard']
  today?: string
  endDate?: string
  label?: string
  /**
   * Every window ends on a date, as a season's do: one added without an end
   * runs to the next window, or to `endDate` (today at the earliest), and
   * an end can be moved but not taken away.
   */
  requireEnd?: boolean
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [choosing, setChoosing] = useState<Choosing | null>(null)
  const [error, setError] = useState('')
  // The windows as last given, read when a week's hours come in after the
  // render it was drawn in (its unmount), so they land on what the host
  // holds now.
  const latest = useRef(value)
  latest.current = value
  // Each start a Starts row moved, to the window's start now: a week keyed
  // by the old start still lands on its window.
  const [moved] = useState(() => new Map<string, string>())
  // A start the windows hold is a live window's, however it came there
  // (added, re-dated, or the host's): a week keyed by it is that window's,
  // so a move from there before no longer applies, and the week of a window
  // removed from it later is dropped, not landed on the moved one.
  useLayoutEffect(() => {
    for (const period of value) moved.delete(period.from)
  }, [value, moved])
  const change = (changed: WindowPeriod[]): boolean => {
    const windows = requireEnd ? ended(changed) : changed
    try {
      asWindowPeriods(windows)
      setError('')
      onChange(windows)
      // What the host now holds, before it draws again: a second week that
      // sends in the same commit (each saving as the editor unmounts) lands
      // its hours on these, not on the windows without the first's.
      latest.current = windows
      return true
    } catch (failure) {
      setError(`${(failure as Error).message}.`)
      return false
    }
  }
  // A week's hours land on its window by start, in the windows as they
  // are now; a removed window's are dropped.
  const changeHours = (from: string, hours: WindowPeriod['hours']): void => {
    const windows = latest.current
    const start = windows.some(period => period.from === from)
      ? from
      : moved.get(from)
    if (start == null || !windows.some(period => period.from === start)) return
    change(
      windows.map(period =>
        period.from === start ? { ...period, hours } : period
      )
    )
  }
  // Each window's week saves through one callback per start, kept for the
  // editor's life, so a render of the host draws only the weeks whose
  // hours changed; it lands through the latest changeHours.
  const latestHours = useRef(changeHours)
  latestHours.current = changeHours
  const [weekChanges] = useState(
    () => new Map<string, (hours: WindowPeriod['hours']) => void>()
  )
  const weekChange = (
    from: string
  ): ((hours: WindowPeriod['hours']) => void) => {
    let found = weekChanges.get(from)
    if (found == null) {
      found = hours => {
        latestHours.current(from, hours)
      }
      weekChanges.set(from, found)
    }
    return found
  }
  // A window without an end runs to the next one. The last runs to
  // `endDate` when that is after its start; one added after it runs as long
  // as the window before it, or to the end of its year.
  const ended = (windows: WindowPeriod[]): WindowPeriod[] =>
    windows.map((period, index) => {
      if (period.until != null) return period
      const next = windows[index + 1]
      if (next != null) return { ...period, until: addDays(next.from, -1) }
      if (endDate != null && endDate >= period.from)
        return { ...period, until: endDate }
      const before = windows[index - 1]
      return {
        ...period,
        until:
          before?.until != null
            ? addDays(period.from, daysBetween(before.from, before.until))
            : `${period.from.slice(0, 4)}-12-31`
      }
    })
  const dateName = (day: string): string =>
    day === LEGACY_WINDOW_START ? 'Existing hours' : dateLabel(day)
  const chosen =
    choosing == null || choosing === 'add' ? undefined : value[choosing.index]
  const initial =
    choosing === 'add'
      ? value.at(-1)?.from
      : choosing?.end === 'from'
        ? chosen?.from
        : (chosen?.until ??
          (choosing != null && value[choosing.index + 1] != null
            ? addDays(value[choosing.index + 1].from, -1)
            : (endDate ?? today)))
  return (
    <View style={styles.editor}>
      {value.length === 0 && (
        <Text style={styles.meta}>
          No time windows. No games can be scheduled.
        </Text>
      )}
      {value.map((period, index) => (
        <View key={period.from} style={styles.editor}>
          <View style={styles.heading}>
            <Text style={styles.title}>
              {period.from === LEGACY_WINDOW_START
                ? 'Existing hours'
                : period.until == null
                  ? `From ${monthDay(period.from, period.from.slice(0, 4) !== today.slice(0, 4))}`
                  : `${monthDay(period.from, period.from.slice(0, 4) !== today.slice(0, 4))} – ${monthDay(period.until, period.until.slice(0, 4) !== today.slice(0, 4))}`}
            </Text>
            <DangerText
              label="Remove"
              accessibilityLabel={`Remove ${label} from ${dateName(period.from)}`}
              disabled={disabled}
              onPress={() => {
                change(value.filter((_, i) => i !== index))
              }}
            />
          </View>
          <ActionList bounded>
            <ActionRow
              title="Starts"
              detail={dateName(period.from)}
              openLabel={`Change the start of ${label} from ${dateName(period.from)}`}
              onOpen={
                disabled
                  ? undefined
                  : () => {
                      setChoosing({ index, end: 'from' })
                    }
              }
            />
            <ActionRow
              title="Ends"
              detail={
                period.until != null
                  ? dateName(period.until)
                  : index < value.length - 1
                    ? 'When the next period begins'
                    : endDate == null || requireEnd
                      ? 'No end date'
                      : 'End of season'
              }
              openLabel={`Change the end of ${label} from ${dateName(period.from)}`}
              onOpen={
                disabled
                  ? undefined
                  : () => {
                      setChoosing({ index, end: 'until' })
                    }
              }
            />
          </ActionList>
          <WeekScheduleBlocks
            label={`${label} from ${dateName(period.from)}`}
            value={period.hours}
            readOnly={readOnly}
            saving={saving}
            scrollToKeyboard={scrollToKeyboard}
            onChange={weekChange(period.from)}
          />
        </View>
      ))}
      {error !== '' && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      <Button
        label="Add another time window"
        kind="secondary"
        disabled={disabled}
        onPress={() => {
          if (value.length === 0) change([{ from: today, hours: [] }])
          else setChoosing('add')
        }}
      />
      {choosing != null && (
        <PickerDialog
          onClose={() => {
            setChoosing(null)
          }}
        >
          <CalendarPicker
            value={
              initial == null || initial === LEGACY_WINDOW_START
                ? today
                : initial
            }
            onCancel={() => {
              setChoosing(null)
            }}
            onChoose={date => {
              setChoosing(null)
              if (choosing === 'add') {
                if (value.some(period => period.from === date)) {
                  setError('A period already starts on that date.')
                  return
                }
                change(addWindowPeriod(value, date))
              } else {
                const from = value[choosing.index].from
                const kept = change(
                  value
                    .map((period, i) =>
                      i === choosing.index
                        ? { ...period, [choosing.end]: date }
                        : period
                    )
                    .sort((a, b) => a.from.localeCompare(b.from))
                )
                if (kept && choosing.end === 'from' && date !== from) {
                  for (const [old, now] of moved)
                    if (now === from) moved.set(old, date)
                  moved.set(from, date)
                }
              }
            }}
            other={
              choosing !== 'add' && choosing.end === 'until' && !requireEnd
                ? {
                    label: 'No end date',
                    onPress: () => {
                      setChoosing(null)
                      change(
                        value.map((period, i) =>
                          i === choosing.index
                            ? { from: period.from, hours: period.hours }
                            : period
                        )
                      )
                    }
                  }
                : undefined
            }
          />
        </PickerDialog>
      )}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  editor: { gap: theme.rem(0.75) },
  heading: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const
  },
  title: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor
  },
  meta: { fontSize: theme.rem(0.9375), color: theme.secondaryTextColor },
  error: { fontSize: theme.rem(0.9375), color: theme.dangerColor }
}))
