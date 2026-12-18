import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Text, View } from 'react-native'

import { addDays, daysBetween, monthDay } from '../../common/calendarDates'
import { calendarDateText } from '../../common/groupCreation'
import { type WeekdayHours, WEEKDAYS } from '../../common/weeklyHours'
import {
  asWindowPeriods,
  LEGACY_WINDOW_START,
  MAX_WINDOW_PERIODS,
  type WindowPeriod
} from '../../common/windowPeriods'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ActionRow, CardThemeScope } from './ActionRow'
import { dateLabel } from './BlackoutDatesEditor'
import { BluePillButton } from './BluePillButton'
import { DangerText } from './DangerText'
import { DateRangeDialog, DateRangeRow, dateRangeText } from './DateRangeRow'
import { ListCard } from './ListCard'
import {
  WeekScheduleBlocks,
  type WeekScheduleBlocksProps
} from './WeekScheduleBlocks'

/** The dates and weekly hours every kind of window has. */
export interface DateWindow {
  from: string
  /** Its last day; with none, it runs until the next window begins. */
  until?: string
  hours: WeekdayHours[]
}

/** A window's dates as the calendar gives them. */
export type DateWindowRange = Pick<DateWindow, 'from' | 'until'>

export interface DateWindowsEditorProps<W extends DateWindow> {
  value: W[]
  onChange: (windows: W[]) => void
  /** The windows' name, in every accessible name: `Field hours`. */
  label: string
  /**
   * The day whose year a header leaves out, and whose month the calendar
   * opens on: the viewer's own when left out.
   */
  today?: string
  /**
   * Locks the date controls: Remove, Dates and the add pill. A save in
   * flight never locks the hours, which only `readOnly` does.
   */
  disabled?: boolean
  /** The hours can be read and not changed. */
  readOnly?: boolean
  /** The host's save of the windows is unanswered: marks each week busy. */
  saving?: boolean
  /** Scrolls the screen so a week's focused field clears the keyboard. */
  scrollToKeyboard?: WeekScheduleBlocksProps['scrollToKeyboard']
  /** The step a week's typed times round to. */
  minuteStep?: WeekScheduleBlocksProps['minuteStep']
  /**
   * Every window ends on a date, as a division's do: the calendar offers no
   * `No end date`, and a window given without an end gets one at the next
   * change (`withEnds`).
   */
  requireEnd?: boolean
  /** The day a last window given without an end runs to. */
  endDate?: string
  /** The window the add pill makes of a range: every day on, all day. */
  make?: (range: DateWindowRange) => W
  /** Throws why these windows can't be kept; the editor shows it. */
  validate?: (windows: W[]) => void
  /**
   * The screen's own rows between a window's dates and its week, each keyed.
   * Keep it, `testID` and `scrollToKeyboard` the same on every render: a new
   * one draws every card.
   */
  rows?: (
    window: W,
    update: (patch: Partial<W>) => void
  ) => React.ReactElement[]
  /** Each card's test id, by its place. */
  testID?: (index: number) => string
  /** The most windows there can be. */
  max?: number
  /** What to say while there is no window. */
  empty?: string
}

/** The window hours saved before windows had dates are kept in. */
const LEGACY_NAME = 'Existing hours'

const noonOf = (day: string): Date => new Date(`${day}T12:00:00`)

/** Whether the host's save is unanswered, which only the weeks read. */
const WindowsSaving = createContext(false)

/**
 * A window's week, which reads the host's busy flag itself: a save going
 * out or answering draws the weeks, not their cards.
 */
function WindowWeek(
  props: Omit<WeekScheduleBlocksProps, 'saving' | 'inCard'>
): React.ReactElement {
  return (
    <WeekScheduleBlocks {...props} inCard saving={useContext(WindowsSaving)} />
  )
}

/** Whether two plain values (JSON's kinds: records, arrays and scalars) are equal. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameJson(item, b[index]))
    )
  if (typeof a !== 'object' || typeof b !== 'object' || a == null || b == null)
    return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  return (
    keys.length === Object.keys(right).length &&
    keys.every(key => sameJson(left[key], right[key]))
  )
}

/**
 * `next` with each window equal to the one `drawn` has at its start kept as
 * the drawn object, and in a window that changed, each value equal to the
 * drawn one kept: an edit, or a save's answer (the server's parse, all new
 * objects), gives an unchanged window's card and week the props they had.
 */
export function keepWindows<W extends DateWindow>(
  drawn: readonly W[],
  next: readonly W[]
): W[] {
  return next.map(window => {
    const before = drawn.find(item => item.from === window.from)
    if (before == null) return window
    if (sameJson(before, window)) return before
    const kept = { ...window }
    for (const key of Object.keys(window) as Array<keyof W>)
      if (sameJson(before[key], window[key])) kept[key] = before[key]
    return kept
  })
}

/**
 * Every window with an end date. One without runs to the day before the
 * next; the last runs to `endDate` when that is on or after its start, else
 * as long as the window before it, else to the end of its year. One that
 * starts on the next one's day keeps no end, so the check refuses the shared
 * start rather than an end before a start nobody chose.
 */
function withEnds<W extends DateWindow>(windows: W[], endDate?: string): W[] {
  return windows.map((window, index) => {
    if (window.until != null) return window
    const next = windows[index + 1]
    if (next != null)
      return next.from > window.from
        ? { ...window, until: addDays(next.from, -1) }
        : window
    if (endDate != null && endDate >= window.from)
      return { ...window, until: endDate }
    const before = windows[index - 1]
    return {
      ...window,
      until:
        before?.until != null
          ? addDays(window.from, daysBetween(before.from, before.until))
          : `${window.from.slice(0, 4)}-12-31`
    }
  })
}

const byStart = (a: DateWindow, b: DateWindow): number =>
  a.from.localeCompare(b.from)

/** A window from the calendar alone: every day on, all day. */
export function allDay(range: DateWindowRange): DateWindow {
  return {
    ...range,
    hours: WEEKDAYS.map((_, weekday) => ({
      weekday,
      start: '00:00',
      end: '24:00'
    }))
  }
}

/** A window with a patch made; an end patched away leaves no key behind. */
function patched<W extends DateWindow>(window: W, patch: WindowPatch<W>): W {
  const next = { ...window, ...patch }
  if (next.until == null) delete (next as DateWindow).until
  return next
}

/**
 * How a window's header reads: its dates, each with its year only where that
 * is not today's.
 */
function headerText({ from, until }: DateWindowRange, today: string): string {
  const day = (date: string): string => yearDay(date, today)
  if (from === LEGACY_WINDOW_START)
    return until == null ? LEGACY_NAME : `Until ${day(until)}`
  return until == null ? `From ${day(from)}` : `${day(from)} – ${day(until)}`
}

/** A date with its year only where that is not today's. */
const yearDay = (date: string, today: string): string =>
  monthDay(date, date.slice(0, 4) !== today.slice(0, 4))

/**
 * Where a window with no end stops while another follows it: the day before
 * that one starts, so the days after the later window ends read as having no
 * hours.
 */
function endNote(
  { until }: DateWindowRange,
  nextFrom: string | undefined,
  today: string
): string | undefined {
  if (until != null || nextFrom == null) return undefined
  return `Ends ${yearDay(addDays(nextFrom, -1), today)}, when the next window starts`
}

type WindowPatch<W extends DateWindow> = Partial<W> | Partial<DateWindow>

interface DateWindowCardProps<W extends DateWindow> extends Pick<
  DateWindowsEditorProps<W>,
  'readOnly' | 'scrollToKeyboard' | 'minuteStep' | 'rows'
> {
  window: W
  /** The start of the window after it, which ends one with no end. */
  nextFrom?: string
  label: string
  today: string
  testID?: string
  locked: boolean
  /** Whether its calendar offers `No end date`. */
  openEnded: boolean
  /** Takes the dates or the hours, or a setting the host's `rows` change. */
  update: (patch: WindowPatch<W>) => void
  remove: () => void
}

/**
 * One window. Memoized, with callbacks the editor keeps per window and each
 * unchanged window kept as it was (`keepWindows`): an edit draws only the
 * card whose window changed, and a save going or answering draws no card.
 */
const DateWindowCard = React.memo(function DateWindowCard<
  W extends DateWindow
>({
  window,
  nextFrom,
  label,
  today,
  testID,
  locked,
  openEnded,
  readOnly,
  scrollToKeyboard,
  minuteStep,
  rows,
  update,
  remove
}: DateWindowCardProps<W>): React.ReactElement {
  const [dating, setDating] = useState(false)
  const changeHours = useCallback(
    (hours: WeekdayHours[]) => {
      update({ hours })
    },
    [update]
  )
  const legacy = window.from === LEGACY_WINDOW_START
  const name = `${label} from ${legacy ? LEGACY_NAME : dateLabel(window.from)}`
  const range = {
    startsOn: legacy ? null : window.from,
    endsOn: window.until ?? null
  }
  const dates = {
    ...range,
    now: noonOf(today),
    onChoose: ({ startsOn, endsOn }: { startsOn: string; endsOn: string }) => {
      update({ from: startsOn, until: endsOn })
    }
  }
  return (
    <>
      <CardThemeScope>
        <ListCard testID={testID}>
          <ActionRow
            title={headerText(window, today)}
            detail={endNote(window, nextFrom, today)}
            end={
              <DangerText
                label="Remove"
                accessibilityLabel={`Remove ${name}`}
                disabled={locked}
                onPress={remove}
              />
            }
          />
          <DateRangeRow
            title="Dates"
            {...dates}
            emptyText={LEGACY_NAME}
            accessibilityLabel={`Dates of ${name}: ${dateRangeText(range, LEGACY_NAME)}`}
            disabled={locked}
            onOpen={() => {
              setDating(true)
            }}
          />
          {rows?.(window, update)}
          <WindowWeek
            label={name}
            value={window.hours}
            readOnly={readOnly}
            minuteStep={minuteStep}
            scrollToKeyboard={scrollToKeyboard}
            onChange={changeHours}
          />
        </ListCard>
      </CardThemeScope>
      {/* Beside the card's theme, not in it: the dialog has the screen's background. */}
      {dating && (
        <DateRangeDialog
          {...dates}
          onNoEnd={
            openEnded
              ? from => {
                  update({ from, until: undefined })
                }
              : undefined
          }
          onClose={() => {
            setDating(false)
          }}
        />
      )}
    </>
  )
}) as <W extends DateWindow>(
  props: DateWindowCardProps<W>
) => React.ReactElement

/**
 * The date windows of a venue, a field, a division or its practices: each one a
 * card with its dates, Remove and its week, and a pill that adds another.
 */
export function DateWindowsEditor<W extends DateWindow = WindowPeriod>({
  value,
  onChange,
  label,
  today = calendarDateText(new Date())!,
  disabled = false,
  readOnly = false,
  saving = false,
  scrollToKeyboard,
  minuteStep,
  requireEnd = false,
  endDate,
  make = allDay as (range: DateWindowRange) => W,
  validate = asWindowPeriods,
  rows,
  testID,
  max = MAX_WINDOW_PERIODS,
  empty
}: DateWindowsEditorProps<W>): React.ReactElement {
  const styles = getStyles(useTheme())
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const drawn = useRef<W[]>([])
  const windows = useMemo(() => keepWindows(drawn.current, value), [value])
  // The windows as last given, read when a week's hours come in after the
  // render it was drawn in (its unmount), so they land on what the host
  // holds now.
  const latest = useRef(windows)
  latest.current = windows
  // Each start a window was moved from, to its start now: a week keyed by
  // the old start still lands on its window.
  const [moved] = useState(() => new Map<string, string>())
  useLayoutEffect(() => {
    drawn.current = windows
    // A start the windows hold is a live window's, however it came there
    // (added, re-dated, or the host's): a week keyed by it is that window's,
    // so a move from there before no longer applies, and the week of a window
    // removed from it later is dropped, not landed on the moved one.
    for (const window of windows) moved.delete(window.from)
  }, [windows, moved])
  /** Gives the host these windows, or says why they can't be kept. */
  const change = (changed: W[]): boolean => {
    const next = requireEnd ? withEnds(changed, endDate) : changed
    try {
      validate(next)
    } catch (failure) {
      setError(`${(failure as Error).message}.`)
      return false
    }
    setError('')
    onChange(next)
    // What the host now holds, before it draws again: a second week that
    // sends in the same commit (each saving as the editor unmounts) lands
    // its hours on these, not on the windows without the first's.
    latest.current = next
    return true
  }
  // A patch lands on its window by start, in the windows as they are now, or
  // the start the window moved to; a removed window's is dropped.
  const update = (from: string, patch: WindowPatch<W>): void => {
    const held = latest.current
    const start = held.some(window => window.from === from)
      ? from
      : moved.get(from)
    if (start == null || !held.some(window => window.from === start)) return
    const kept = change(
      held
        .map(window =>
          window.from === start ? patched(window, patch) : window
        )
        .sort(byStart)
    )
    const to = patch.from
    if (!kept || to == null || to === start) return
    for (const [old, now] of moved) if (now === start) moved.set(old, to)
    moved.set(start, to)
  }
  const remove = (from: string): void => {
    change(latest.current.filter(window => window.from !== from))
  }
  // Each card calls the latest steps through callbacks kept per start for the
  // editor's life, so a render of the host draws only the cards whose window
  // changed.
  const steps = useRef({ update, remove })
  steps.current = { update, remove }
  const [actions] = useState(
    () => new Map<string, Pick<DateWindowCardProps<W>, 'update' | 'remove'>>()
  )
  const actionsOf = (
    from: string
  ): Pick<DateWindowCardProps<W>, 'update' | 'remove'> => {
    let found = actions.get(from)
    if (found == null) {
      found = {
        update: patch => {
          steps.current.update(from, patch)
        },
        remove: () => {
          steps.current.remove(from)
        }
      }
      actions.set(from, found)
    }
    return found
  }
  const add = (range: DateWindowRange): void => {
    change([...latest.current, make(range)].sort(byStart))
  }
  return (
    <View style={styles.editor}>
      {windows.length === 0 && empty != null && (
        <Text style={styles.empty}>{empty}</Text>
      )}
      <WindowsSaving.Provider value={saving}>
        {windows.map((window, index) => (
          <DateWindowCard
            key={window.from}
            window={window}
            // Only a window with no end reads the next one's start: a card
            // with an end draws nothing new when the window after it changes.
            nextFrom={
              window.until == null ? windows[index + 1]?.from : undefined
            }
            label={label}
            today={today}
            testID={testID?.(index)}
            locked={disabled}
            openEnded={!requireEnd}
            readOnly={readOnly}
            scrollToKeyboard={scrollToKeyboard}
            minuteStep={minuteStep}
            rows={rows}
            {...actionsOf(window.from)}
          />
        ))}
      </WindowsSaving.Provider>
      {error !== '' && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      {windows.length >= max && (
        <Text style={styles.empty}>{`At most ${max} date windows.`}</Text>
      )}
      <BluePillButton
        label="Add date window"
        disabled={disabled || windows.length >= max}
        onPress={() => {
          setAdding(true)
        }}
      />
      {adding && (
        <DateRangeDialog
          startsOn={null}
          endsOn={null}
          now={noonOf(today)}
          onChoose={({ startsOn, endsOn }) => {
            add({ from: startsOn, until: endsOn })
          }}
          onNoEnd={
            requireEnd
              ? undefined
              : from => {
                  add({ from })
                }
          }
          onClose={() => {
            setAdding(false)
          }}
        />
      )}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  editor: { gap: theme.rem(1) },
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
