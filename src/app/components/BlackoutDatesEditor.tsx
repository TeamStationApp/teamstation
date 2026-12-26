import React, {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import {
  type BaseAnimationBuilder,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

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
import { DateRangePicker } from './DateRangePicker'
import { InPlaceFade } from './InPlaceFade'
import { Modal } from './Modal'
import {
  Moved,
  nextFrame,
  useMovedAround,
  useNudge,
  useShifted,
  useTakenBack
} from './Moved'
import { PickerDialog, useKeptDialog } from './PickerDialog'
import { EASE_OUT, useReorderedRows } from './presenceMotion'
import { RadioMark } from './RadioMark'
import { ControlsBusy, LIT, RemoveText } from './RemoveText'
import { type LeavingEntry, Reveal, useLeaving } from './Reveal'
import { settingRowStyles } from './settings/settingRowStyles'
import { SettingToggleRow } from './settings/SettingToggleRow'
import { useMotionPreference } from './useMotionPreference'

const LONG_DATE = new Intl.DateTimeFormat('en', {
  timeZone: 'UTC',
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric'
})

/** "2027-07-04" as "Sunday, July 4, 2027". */
export function dateLabel(date: string): string {
  return LONG_DATE.format(new Date(`${date}T12:00:00Z`))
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

const NO_SPANS: TimedBlackout[] = []
const sameDay = (a: string, b: string): boolean => a === b
const sameSpan = (a: TimedBlackout, b: TimedBlackout): boolean =>
  a.date === b.date && a.start === b.start && a.end === b.end

/**
 * The list as last drawn while the one given says the same: a save's answer,
 * all new objects, then draws no card.
 */
function useKeptList<T>(
  value: readonly T[],
  same: (a: T, b: T) => boolean
): readonly T[] {
  const drawn = useRef(value)
  const kept = useMemo(() => {
    const before = drawn.current
    return before.length === value.length &&
      value.every((item, index) => same(item, before[index]))
      ? before
      : value
  }, [value, same])
  useLayoutEffect(() => {
    drawn.current = kept
  }, [kept])
  return kept
}

/** One blackout as its card shows it. */
interface BlackoutItem {
  id: string
  title: string
  detail: string
  spoken: string
  /** The days it closes: a timed one's, its only one. */
  days: string[]
  range?: DateRange
  span?: TimedBlackout
}

type BlackoutWords = Omit<BlackoutItem, 'id'>

const itemKey = (item: BlackoutItem): string => item.id

/** The blackouts in calendar order, the whole-day ones joined into ranges. */
function blackoutWords(
  dates: readonly string[],
  spans: readonly TimedBlackout[]
): BlackoutWords[] {
  return [
    ...blackoutRanges(dates).map(range => ({
      key: range.from,
      words: {
        ...blackoutRangeLabel(range),
        days: rangeDates(range.from, range.to),
        range
      }
    })),
    ...spans.map(span => {
      const times = `${clockLabel(span.start)} – ${clockLabel(span.end)}`
      return {
        key: `${span.date}/${span.start}/${span.end}`,
        words: {
          title: `${monthDay(span.date)}, ${times}`,
          detail: span.date.slice(0, 4),
          spoken: `${dateLabel(span.date)}, ${times}`,
          days: [span.date],
          span
        }
      }
    })
  ]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(row => row.words)
}

/** Whether two blackouts that share a day are one that changed. */
function sameBlackout(a: BlackoutWords, b: BlackoutWords): boolean {
  if (a.span == null || b.span == null) return a.span === b.span
  return a.span.start <= b.span.end && b.span.start <= a.span.end
}

/**
 * Each blackout with the card it is drawn on. A range's start changes as
 * ranges join and part, so a card follows its days: a blackout takes the
 * first card of its kind that shares a day with it and is not taken, one on
 * show before one still leaving, and otherwise gets a card of its own.
 */
function withCards(
  next: readonly BlackoutWords[],
  drawn: ReadonlyArray<LeavingEntry<BlackoutItem>>,
  mint: () => string
): BlackoutItem[] {
  const ids = new Map<BlackoutWords, string>()
  const taken = new Set<string>()
  for (const live of [true, false]) {
    const byDay = new Map<string, BlackoutItem[]>()
    for (const { item, shown } of drawn)
      if (shown === live)
        for (const day of item.days) {
          const there = byDay.get(day)
          if (there == null) byDay.set(day, [item])
          else there.push(item)
        }
    for (const words of next) {
      if (ids.has(words)) continue
      for (const day of words.days) {
        const found = byDay
          .get(day)
          ?.find(item => !taken.has(item.id) && sameBlackout(item, words))
        if (found == null) continue
        taken.add(found.id)
        ids.set(words, found.id)
        break
      }
    }
  }
  return next.map(words => ({ id: ids.get(words) ?? mint(), ...words }))
}

interface BlackoutRangeListProps {
  dates: readonly string[]
  timedValue?: readonly TimedBlackout[]
  disabled?: boolean
  /** Can't be removed while a write is out, and look as they did. */
  busy?: boolean
  onRemove?: (range: DateRange) => void
  onRemoveTimed?: (span: TimedBlackout) => void
}

/**
 * Whole-day ranges and partial closures, a card each, in calendar order. With
 * no `onRemove` they are only read; `disabled` keeps each Remove, dimmed.
 * A host drawing again with lists that say the same draws no card, and a
 * Remove or an add draws only the cards whose words change.
 */
export function BlackoutRangeList(
  props: BlackoutRangeListProps
): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View style={styles.list}>
      <KeptBlackoutCards {...props} />
    </View>
  )
}

/** The cards alone, for a stack with the gap they each leave after them. */
function KeptBlackoutCards({
  dates,
  timedValue = NO_SPANS,
  busy = false,
  ...props
}: BlackoutRangeListProps): React.ReactElement {
  return (
    <ControlsBusy.Provider value={busy}>
      <BlackoutCards
        {...props}
        dates={useKeptList(dates, sameDay)}
        timedValue={useKeptList(timedValue, sameSpan)}
      />
    </ControlsBusy.Provider>
  )
}

/**
 * The cards, drawn only when a list, the lock or a remove changes, or with
 * Reduce Motion on the page's arrangement. One that comes grows in and one
 * that goes shrinks out, inert meanwhile.
 */
const BlackoutCards = React.memo(function BlackoutCards({
  dates,
  timedValue = NO_SPANS,
  disabled = false,
  onRemove,
  onRemoveTimed
}: Omit<BlackoutRangeListProps, 'busy'>): React.ReactElement {
  const gap = useTheme().rem(1)
  const minted = useRef(0)
  // The cards of the last commit, the ones still leaving included.
  const drawn = useRef<ReadonlyArray<LeavingEntry<BlackoutItem>>>([])
  const items = useMemo(
    () =>
      withCards(blackoutWords(dates, timedValue), drawn.current, () =>
        String(++minted.current)
      ),
    [dates, timedValue]
  )
  const cards = useLeaving(items, itemKey)
  // Each card's Remove is the one callback below, given the card's id, so a
  // card draws again only when its own words or the lock change. One that is
  // leaving is not among them.
  const steps = useRef<(id: string) => void>(undefined)
  steps.current = id => {
    const item = items.find(one => one.id === id)
    if (item?.range != null) onRemove?.(item.range)
    if (item?.span != null) onRemoveTimed?.(item.span)
  }
  useLayoutEffect(() => {
    drawn.current = cards.entries
  })
  const [remove] = useState(() => (id: string): void => {
    steps.current?.(id)
  })
  // Nothing here is dragged.
  const dropped = useRef(false)
  const keys = items.map(itemKey)
  const reordered = useReorderedRows(cards.entries, dropped)
  useTakenBack(reordered.layout != null)
  // A card whose own words change may change its height with them: its parts
  // move, not the card.
  const { moved, resized } = useMovedAround(
    new Map(items.map(item => [item.id, `${item.title}\n${item.detail}`])),
    useShifted(keys)
  )
  return (
    <>
      {reordered.rows.map(({ key, item, shown, fresh }) => (
        <Reveal
          key={key}
          gentle
          shown={shown}
          appear={fresh}
          gapAfter={gap}
          layout={
            shown && !resized.has(key) ? (moved ?? reordered.layout) : undefined
          }
          onGone={() => {
            nextFrame(() => {
              cards.gone(key)
            })
          }}
        >
          <BlackoutCard
            id={key}
            title={item.title}
            detail={item.detail}
            spoken={item.spoken}
            layout={resized.has(key) ? moved : undefined}
            disabled={disabled}
            onRemove={
              (item.span == null ? onRemove : onRemoveTimed) == null
                ? undefined
                : remove
            }
          />
        </Reveal>
      ))}
    </>
  )
})

/** One blackout's card: its dates and year, and its Remove when it has one. */
const BlackoutCard = React.memo(function BlackoutCard({
  id,
  title,
  detail,
  spoken,
  layout,
  disabled,
  onRemove
}: {
  id: string
  title: string
  detail: string
  spoken: string
  /** Its Remove's own move, when its words change (`useMovedAround`). */
  layout?: BaseAnimationBuilder
  disabled: boolean
  onRemove?: (id: string) => void
}): React.ReactElement {
  return (
    <ActionList bounded>
      <ActionRow
        title={title}
        detail={detail}
        fades
        layout={layout}
        end={
          onRemove != null && (
            <RemoveText
              accessibilityLabel={`Remove blackout ${spoken}`}
              locked={disabled}
              onPress={() => {
                onRemove(id)
              }}
            />
          )
        }
      />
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
  const list = useKeptDialog()
  const reduced = useMotionPreference(true)
  // The time the list opened with, whose mark stays while the list leaves.
  const [marked, setMarked] = useState(time)
  const theme = useTheme()
  const styles = getStyles(theme)
  const row = settingRowStyles(theme)
  const insets = useInsets()
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Blackout ${which.toLowerCase()} time`}
        style={row.row}
        onPress={() => {
          setMarked(time)
          list.handleOpen()
        }}
      >
        <Text style={[row.title, row.text]}>{which} time</Text>
        <InPlaceFade id={time} anchor="end">
          <Text style={styles.time} numberOfLines={1}>
            {clockLabel(time)}
          </Text>
        </InPlaceFade>
      </Pressable>
      {list.opening > 0 && (
        <Modal
          key={list.opening}
          visible={list.visible}
          animationType={reduced ? 'fade' : 'slide'}
          presentationStyle="fullScreen"
          onRequestClose={list.handleClose}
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
                onPress={list.handleClose}
              />
            </View>
            <ScrollView>
              {options.map(option => (
                <Pressable
                  key={option}
                  accessibilityRole="button"
                  accessibilityLabel={clockLabel(option)}
                  accessibilityState={{ selected: option === marked }}
                  style={[row.row, styles.option]}
                  onPress={() => {
                    if (!list.visible) return
                    onChoose(option)
                    list.handleClose()
                  }}
                >
                  <Text style={[row.title, row.text]}>
                    {clockLabel(option)}
                  </Text>
                  <RadioMark on={option === marked} />
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </Modal>
      )}
    </>
  )
}

/** What the add dialog gives: a range of whole days, or one day's times. */
interface BlackoutChoice {
  startsOn: string
  endsOn: string
  times?: { start: string; end: string }
}

// The viewer's setting chose this fade, so Reanimated must not skip it too.
const PANEL_OUT = {
  duration: 120,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const PANEL_IN = { ...PANEL_OUT, duration: 160 }

/**
 * The dialog that adds a blackout: a calendar, "All day", and the times of a
 * blackout that is not. Turned, "All day" grows the time rows in or shrinks
 * them out. With Reduce Motion on the switch turns at once, and the panel
 * fades out, changes its layout while it can't be seen, and fades in.
 */
function AddBlackoutDialog({
  visible,
  timed,
  today,
  onChoose,
  onClose
}: {
  visible: boolean
  /** Whether a blackout can close part of a day. */
  timed: boolean
  today?: string
  onChoose: (choice: BlackoutChoice) => void
  onClose: () => void
}): React.ReactElement {
  const gap = useTheme().rem(1)
  const reduced = useMotionPreference(true)
  const [allDay, setAllDay] = useState(true)
  // What it is laid out for: behind `allDay` while the panel fades out.
  const [laidOut, setLaidOut] = useState(true)
  const [start, setStart] = useState('09:00')
  const [end, setEnd] = useState('17:00')
  const wanted = useRef(true)
  const opacity = useSharedValue(1)
  const panelStyle = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const layOut = useCallback(() => {
    setLaidOut(wanted.current)
  }, [])
  useLayoutEffect(() => {
    opacity.value = withTiming(1, PANEL_IN)
  }, [laidOut, opacity])
  const turn = (on: boolean): void => {
    wanted.current = on
    setAllDay(on)
    if (!reduced) setLaidOut(on)
    // Turned back before the layout changed: in again, as it was.
    else if (on === laidOut) opacity.value = withTiming(1, PANEL_IN)
    else
      opacity.value = withTiming(0, PANEL_OUT, done => {
        if (done === true) scheduleOnRN(layOut)
      })
  }
  const times = (
    <>
      <BlackoutTimeRow
        which="Start"
        time={start}
        options={halfHours.slice(0, -1)}
        onChoose={time => {
          setStart(time)
          if (time >= end) setEnd(halfHours[halfHours.indexOf(time) + 1])
        }}
      />
      <BlackoutTimeRow
        which="End"
        time={end}
        options={halfHours.filter(time => time > start)}
        onChoose={setEnd}
      />
    </>
  )
  return (
    <PickerDialog
      visible={visible}
      fades
      panelStyle={panelStyle}
      onClose={onClose}
    >
      <DateRangePicker
        singleDay={!allDay}
        singleDayLayout={!laidOut}
        now={today == null ? undefined : new Date(`${today}T12:00:00`)}
        onChoose={range => {
          // Already closed, it is only fading out.
          if (!visible) return
          onClose()
          onChoose(allDay ? range : { ...range, times: { start, end } })
        }}
        onCancel={onClose}
      >
        {timed && (
          <SettingToggleRow label="All day" value={allDay} onChange={turn} />
        )}
        {reduced ? (
          !laidOut && times
        ) : (
          <Reveal gentle shown={!laidOut} gapBefore={gap} style={{ gap }}>
            {times}
          </Reveal>
        )}
      </DateRangePicker>
    </PickerDialog>
  )
}

/**
 * Blackout days, kept as a list of dates and shown as ranges: each range
 * removable as a whole, and a calendar that adds a range, or one day, at a
 * time. Ranges that touch or overlap join into one.
 */
export function BlackoutDatesEditor({
  value,
  onChange,
  replaced = 0,
  timedValue = NO_SPANS,
  onTimedChange,
  disabled = false,
  busy = false,
  empty = 'No blackout days.',
  today
}: {
  value: string[]
  onChange: (dates: string[]) => void
  /**
   * Raised by a host that puts other blackouts in place of these: why one of
   * the old could not be added goes with them.
   */
  replaced?: number
  timedValue?: TimedBlackout[]
  onTimedChange?: (spans: TimedBlackout[]) => void
  /** Dims each Remove and the add pill, which then do nothing. */
  disabled?: boolean
  /**
   * A write that locks the screen is out: nothing can be pressed, and
   * everything looks as it did.
   */
  busy?: boolean
  empty?: string
  /** Where the calendar opens; today when left out. */
  today?: string
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  const adding = useKeptDialog()
  const nudge = useNudge()
  const [error, setError] = useState('')
  const [errorOf, setErrorOf] = useState(replaced)
  if (errorOf !== replaced) {
    setErrorOf(replaced)
    setError('')
  }
  /** Shows why a blackout can't be added, or takes it away. */
  const say = (message: string): void => {
    if (message === error) return
    setError(message)
    nudge()
  }
  // The list's removes are kept for the editor's life, so the list draws only
  // for its lists; each acts on the editor's lists as they are now.
  const steps = {
    removeRange: ({ from, to }: DateRange): void => {
      say('')
      onChange(value.filter(date => date < from || date > to))
    },
    // By its value: the span drawn may be an equal one of an earlier answer.
    removeSpan: (span: TimedBlackout): void => {
      say('')
      onTimedChange?.(timedValue.filter(item => !sameSpan(item, span)))
    }
  }
  const latest = useRef(steps)
  latest.current = steps
  const [removes] = useState(() => ({
    handleRange: (range: DateRange): void => {
      latest.current.removeRange(range)
    },
    handleSpan: (span: TimedBlackout): void => {
      latest.current.removeSpan(span)
    }
  }))
  const add = ({ startsOn, endsOn, times }: BlackoutChoice): void => {
    if (times != null && onTimedChange != null) {
      const next = unionTimedBlackouts(timedValue, [
        { date: startsOn, ...times }
      ])
      if (next.length > MAX_BLACKOUT_DAYS)
        say(`Choose at most ${MAX_BLACKOUT_DAYS} timed blackouts.`)
      else {
        say('')
        onTimedChange(next)
      }
      return
    }
    const next = [
      ...new Set([...value, ...rangeDates(startsOn, endsOn)])
    ].sort()
    if (next.length > MAX_BLACKOUT_DAYS)
      say(`Blackouts can cover at most ${MAX_BLACKOUT_DAYS} days.`)
    else {
      say('')
      onChange(next)
    }
  }
  const none = value.length === 0 && timedValue.length === 0
  const { moved, resized } = useMovedAround(new Map([[ERROR, error]]))
  return (
    <View style={styles.list}>
      <Reveal
        gentle
        shown={none}
        gapAfter={gap}
        layout={none ? moved : undefined}
      >
        <Text style={styles.empty}>{empty}</Text>
      </Reveal>
      <KeptBlackoutCards
        dates={value}
        timedValue={timedValue}
        disabled={disabled}
        busy={busy}
        onRemoveTimed={onTimedChange == null ? undefined : removes.handleSpan}
        onRemove={removes.handleRange}
      />
      <Reveal
        resizes
        shown={error !== ''}
        gapAfter={gap}
        layout={error === '' || resized.has(ERROR) ? undefined : moved}
      >
        <InPlaceFade id={error} hold>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        </InPlaceFade>
      </Reveal>
      <Moved style={styles.add}>
        <Button
          label="Add blackout dates"
          kind="dark"
          disabled={disabled || busy}
          style={!disabled && busy && LIT}
          onPress={adding.handleOpen}
        />
      </Moved>
      {adding.opening > 0 && (
        <AddBlackoutDialog
          key={adding.opening}
          visible={adding.visible}
          timed={onTimedChange != null}
          today={today}
          onChoose={add}
          onClose={adding.handleClose}
        />
      )}
    </View>
  )
}

/** The error line's key among what may change its own height. */
const ERROR = 'error'

const getStyles = cacheStyles((theme: Theme) => ({
  scene: { flex: 1, backgroundColor: theme.backgroundColor },
  option: { borderBottomWidth: 1, borderBottomColor: theme.defaultBorderColor },
  time: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    color: theme.linkTextColor
  },
  list: { gap: theme.rem(1) },
  // Centred at its own width, as the pill that adds a date window is.
  add: { alignItems: 'center' as const },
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
