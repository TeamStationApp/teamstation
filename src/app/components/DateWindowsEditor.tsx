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
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { addDays, daysBetween, monthDay } from '../../common/calendarDates'
import { calendarDateText } from '../../common/groupCreation'
import { type WeekdayHours, WEEKDAYS } from '../../common/weeklyHours'
import {
  asWindowPeriods,
  LEGACY_WINDOW_START,
  MAX_WINDOW_PERIODS,
  type WindowPeriod
} from '../../common/windowPeriods'
import { beat, onTold } from '../native/closeProbe'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { ActionRow, CardThemeScope } from './ActionRow'
import { dateLabel } from './BlackoutDatesEditor'
import { BluePillButton } from './BluePillButton'
import { CrossFade } from './CrossFade'
import {
  DateRangeDialog,
  DateRangeRow,
  type DateRangeRowProps,
  dateRangeText
} from './DateRangeRow'
import { ListCard } from './ListCard'
import {
  CarriedFade,
  Moved,
  nextFrame,
  useMovedAround,
  useNudge,
  useShifted,
  useTakenBack
} from './Moved'
import { useKeptDialog } from './PickerDialog'
import { useReorderedTransition } from './presenceMotion'
import { ControlsBusy, LIT, RemoveText } from './RemoveText'
import { type LeavingEntry, Reveal, useLeaving } from './Reveal'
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
  /**
   * Changes as the host replaces every window (a copy, a stale save's new
   * record): the cards leave and new ones come, and what a week of theirs
   * was still to send is dropped.
   */
  replaced?: number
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
  /**
   * A write that locks the screen is out: the date controls can't be pressed,
   * and look as they did.
   */
  busy?: boolean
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

/** A window's Dates row, which reads `ControlsBusy` itself. */
function WindowDates(
  props: Omit<DateRangeRowProps, 'title' | 'emptyText' | 'busy'>
): React.ReactElement {
  return (
    <DateRangeRow
      {...props}
      title="Dates"
      emptyText={LEGACY_NAME}
      busy={useContext(ControlsBusy)}
    />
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

/** A window, and which one it is for the editor's life, whatever its dates. */
interface HeldWindow<W> {
  id: string
  window: W
}

const heldKey = (held: HeldWindow<unknown>): string => held.id

/**
 * How many lists of windows are remembered: more than the changes a reader
 * makes while one save is out.
 */
const REMEMBERED = 20

/**
 * Which window is which as their dates change: an identity stands at one
 * start, and each start remembers the last identity that stood there. The
 * lists before each change are remembered too, for the host to put back.
 */
class WindowIdentities {
  private minted = 0
  /** The lists as each change found them and as it left them, newest last. */
  private readonly past: Array<ReadonlyArray<HeldWindow<DateWindow>>> = []
  private readonly standing = new Map<string, string>()
  private readonly seen = new Map<string, string>()

  mint(): string {
    this.minted++
    return String(this.minted)
  }

  /** The identity last seen at a start. */
  at(from: string): string | undefined {
    return this.seen.get(from)
  }

  stand(held: ReadonlyArray<HeldWindow<DateWindow>>): void {
    for (const { id, window } of held) {
      this.standing.set(id, window.from)
      this.seen.set(window.from, id)
    }
  }

  /** A change made `given` of `before`, which stands before its host answers. */
  change(
    before: ReadonlyArray<HeldWindow<DateWindow>>,
    given: ReadonlyArray<HeldWindow<DateWindow>>
  ): void {
    const { past } = this
    if (!sameJson(past.at(-1), before)) past.push(before)
    past.push(given)
    if (past.length > REMEMBERED) past.splice(0, past.length - REMEMBERED)
    this.stand(given)
  }

  forget(): void {
    this.past.length = 0
    this.standing.clear()
    this.seen.clear()
  }

  /**
   * An identity for each window. Windows that are all as a change left or
   * found them have the ones they had then: refused saves put back the list
   * from before several changes, in which another window may since have taken
   * a start. Otherwise the one standing at its start, else one that stood
   * there before and is no other's, else a new one.
   */
  match(windows: readonly DateWindow[]): string[] {
    for (let index = this.past.length - 1; index >= 0; index--) {
      const held = this.past[index]
      if (
        held.length === windows.length &&
        held.every(({ window }, at) => sameJson(window, windows[at]))
      )
        return held.map(heldKey)
    }
    const taken = new Set<string>()
    const take = (id: string | undefined): string | undefined => {
      if (id == null || taken.has(id)) return undefined
      taken.add(id)
      return id
    }
    const standing = windows.map(({ from }) => {
      const id = this.seen.get(from)
      return id != null && this.standing.get(id) === from ? take(id) : undefined
    })
    return windows.map(
      ({ from }, index) =>
        standing[index] ?? take(this.seen.get(from)) ?? this.mint()
    )
  }
}

/**
 * `next` as `drawn` where the two say the same, and in a window that changed,
 * each value equal to the drawn one kept: an edit, or a save's answer (the
 * server's parse, all new objects), gives an unchanged window's card and week
 * the props they had.
 */
function keepWindow<W extends DateWindow>(
  drawn: HeldWindow<W> | undefined,
  next: HeldWindow<W>
): HeldWindow<W> {
  if (drawn == null) return next
  const before = drawn.window
  const { id, window } = next
  if (sameJson(before, window)) return drawn
  const kept = { ...window }
  for (const key of Object.keys(window) as Array<keyof W>)
    if (sameJson(before[key], window[key])) kept[key] = before[key]
  return { id, window: kept }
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

const byStart = (
  a: HeldWindow<DateWindow>,
  b: HeldWindow<DateWindow>
): number => a.window.from.localeCompare(b.window.from)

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

/** A control's look, which cross-fades as it is locked or not. */
const lockId = (locked: boolean): string => (locked ? 'locked' : 'live')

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
  /** Where one with no end stops, as another follows it (`endNote`). */
  note?: string
  /**
   * The move its parts take in place of the whole card, in a render that
   * changes its height (`useMovedAround`).
   */
  layout?: BaseAnimationBuilder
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
 * unchanged window kept as it was (`keepWindow`): an edit draws only the
 * card whose window changed, and a save or a write that locks draws no card
 * as it goes or answers.
 */
const DateWindowCard = React.memo(function DateWindowCard<
  W extends DateWindow
>({
  window,
  note,
  layout,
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
  const dating = useKeptDialog()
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
            detail={note}
            fades
            layout={layout}
            end={
              <CarriedFade id={lockId(locked)}>
                <RemoveText
                  accessibilityLabel={`Remove ${name}`}
                  locked={locked}
                  onPress={remove}
                />
              </CarriedFade>
            }
          />
          <Animated.View layout={layout}>
            {/* Locked, the row has room for more of a range on one line, and is
                another row: only a box around both can ease between them.
                Where the range alone wraps anew, this one takes each height
                the value's own box eases to, on the phones a frame behind. */}
            <Reveal resizes eases>
              <CarriedFade id={lockId(locked)}>
                <WindowDates
                  {...dates}
                  accessibilityLabel={`Dates of ${name}: ${dateRangeText(range, LEGACY_NAME)}`}
                  disabled={locked}
                  onOpen={dating.handleOpen}
                />
              </CarriedFade>
            </Reveal>
          </Animated.View>
          {rows?.(window, update).map(row => (
            <Animated.View key={row.key} layout={layout}>
              {row}
            </Animated.View>
          ))}
          <Animated.View layout={layout}>
            <WindowWeek
              label={name}
              value={window.hours}
              readOnly={readOnly}
              minuteStep={minuteStep}
              scrollToKeyboard={scrollToKeyboard}
              onChange={changeHours}
            />
          </Animated.View>
        </ListCard>
      </CardThemeScope>
      {/* Beside the card's theme, not in it: the dialog has the screen's background. */}
      {dating.opening > 0 && (
        <DateRangeDialog
          key={dating.opening}
          visible={dating.visible}
          {...dates}
          onNoEnd={
            openEnded
              ? from => {
                  update({ from, until: undefined })
                }
              : undefined
          }
          onClose={dating.handleClose}
        />
      )}
    </>
  )
}) as <W extends DateWindow>(
  props: DateWindowCardProps<W>
) => React.ReactElement

interface WindowRowProps<W extends DateWindow>
  extends
    Omit<DateWindowCardProps<W>, 'window' | 'layout' | 'update' | 'remove'>,
    Omit<LeavingEntry<HeldWindow<W>>, 'key'> {
  /** Which window it is: `key` alone would not reach it. */
  id: string
  /** The whole card's move, while its height stays. */
  whole?: BaseAnimationBuilder
  /** Its parts' in place of it (`DateWindowCardProps.layout`). */
  parts?: BaseAnimationBuilder
  /** The card's own steps, the same object for the editor's life. */
  actions: Pick<DateWindowCardProps<W>, 'update' | 'remove'>
  gone: (id: string) => void
}

/**
 * One window's card in the box it comes and goes in. Memoized: a host that
 * draws again, as at each key typed in a field of its own, draws none.
 */
const WindowRow = React.memo(function WindowRow<W extends DateWindow>({
  id,
  item,
  shown,
  fresh,
  whole,
  parts,
  actions,
  gone,
  ...card
}: WindowRowProps<W>): React.ReactElement {
  return (
    <Reveal
      shown={shown}
      appear={fresh}
      gapAfter={useTheme().rem(1)}
      layout={whole}
      onGone={() => {
        nextFrame(() => {
          gone(id)
        })
      }}
    >
      {/* One that goes is drawn as it last was. */}
      {shown && (
        <DateWindowCard
          {...card}
          {...actions}
          window={item.window}
          layout={parts}
        />
      )}
    </Reveal>
  )
}, standsAsItWas) as <W extends DateWindow>(
  props: WindowRowProps<W>
) => React.ReactElement

/**
 * Whether a row may keep what it drew. One given a move never does: a move is
 * given only in the draw that makes it, so two changes of the page one after
 * the other give the same one, and a row that sat out the second would jump.
 */
function standsAsItWas<P extends object>(before: P, now: P): boolean {
  const keys = Object.keys(now) as Array<keyof P>
  return (
    !('whole' in now && now.whole != null) &&
    keys.length === Object.keys(before).length &&
    keys.every(key => Object.is(before[key], now[key]))
  )
}

/**
 * The date windows of a venue, a field, a division or its practices: each one a
 * card with its dates, Remove and its week, and a pill that adds another. A
 * card that comes grows in, one that goes shrinks out, and one whose dates
 * change stays the same card, sliding to its new place.
 */
export function DateWindowsEditor<W extends DateWindow = WindowPeriod>({
  value,
  onChange,
  replaced = 0,
  label,
  today = calendarDateText(new Date())!,
  disabled = false,
  busy = false,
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
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  const adding = useKeptDialog()
  const nudge = useNudge()
  const [error, setError] = useState('')
  const [identities] = useState(() => new WindowIdentities())
  const drawn = useRef<{ held: Array<HeldWindow<W>>; replaced: number }>({
    held: [],
    replaced
  })
  const held = useMemo(() => {
    const before = drawn.current
    if (before.replaced !== replaced)
      return value.map(window => ({ id: identities.mint(), window }))
    const known = new Map(before.held.map(item => [item.id, item]))
    const ids = identities.match(value)
    return value.map((window, index) =>
      keepWindow(known.get(ids[index]), { id: ids[index], window })
    )
  }, [value, replaced, identities])
  // The windows as last given, read when a week's hours come in after the
  // render it was drawn in (its unmount), so they land on what the host
  // holds now.
  const latest = useRef(held)
  latest.current = held
  useLayoutEffect(() => {
    // The windows replaced, and where they stood, are no longer known.
    if (drawn.current.replaced !== replaced) identities.forget()
    drawn.current = { held, replaced }
    identities.stand(held)
  }, [held, replaced, identities])
  const [errorOf, setErrorOf] = useState(replaced)
  if (errorOf !== replaced) {
    setErrorOf(replaced)
    setError('')
  }
  /** Shows why windows can't be kept, or takes it away. */
  const say = (message: string): void => {
    if (message === error) return
    setError(message)
    nudge()
  }
  /** Gives the host these windows, or says why they can't be kept. */
  const change = (changed: Array<HeldWindow<W>>): void => {
    const windows = changed.map(item => item.window)
    const next = requireEnd ? withEnds(windows, endDate) : windows
    try {
      validate(next)
    } catch (failure) {
      say(`${(failure as Error).message}.`)
      return
    }
    say('')
    const given = changed.map(({ id }, index) => ({ id, window: next[index] }))
    // Each window stands at its new start before the host answers with it.
    identities.change(latest.current, given)
    onChange(next)
    // What the host now holds, before it draws again: a second week that
    // sends in the same commit (each saving as the editor unmounts) lands
    // its hours on these, not on the windows without the first's.
    latest.current = given
  }
  // A patch lands on its window by identity, in the windows as they are now;
  // one of a window that is gone is dropped.
  const update = (id: string, patch: WindowPatch<W>): void => {
    if (!latest.current.some(item => item.id === id)) return
    change(
      latest.current
        .map(item =>
          item.id === id ? { id, window: patched(item.window, patch) } : item
        )
        .sort(byStart)
    )
  }
  const remove = (id: string): void => {
    if (!latest.current.some(item => item.id === id)) return
    change(latest.current.filter(item => item.id !== id))
  }
  // Each card calls the latest steps through callbacks kept per window for
  // the editor's life, so a render of the host draws only the cards whose
  // window changed.
  const steps = useRef({ update, remove })
  steps.current = { update, remove }
  const [actions] = useState(
    () => new Map<string, Pick<DateWindowCardProps<W>, 'update' | 'remove'>>()
  )
  const actionsOf = (
    id: string
  ): Pick<DateWindowCardProps<W>, 'update' | 'remove'> => {
    let found = actions.get(id)
    if (found == null) {
      found = {
        update: patch => {
          steps.current.update(id, patch)
        },
        remove: () => {
          const pressed = Date.now()
          scheduleOnUI(() => {
            'worklet'
            const gaps: number[] = []
            let last = Date.now()
            const look = (): void => {
              const now = Date.now()
              if (now - last > 34) gaps.push(last, now - last)
              last = now
              if (now - pressed < 2500) requestAnimationFrame(look)
              else scheduleOnRN(beat, pressed, gaps)
            }
            requestAnimationFrame(look)
          })
          setTimeout(() => {
            steps.current.remove(id)
          }, 1000)
        }
      }
      actions.set(id, found)
    }
    return found
  }
  const add = (range: DateWindowRange): void => {
    // Dates just removed, added again, are the card that is still leaving.
    const known = identities.at(range.from)
    const id =
      known == null || latest.current.some(item => item.id === known)
        ? identities.mint()
        : known
    change([...latest.current, { id, window: make(range) }].sort(byStart))
  }
  const [probe, setProbe] = useState('')
  useLayoutEffect(() => {
    onTold(setProbe)
  }, [])
  const cards = useLeaving(held, heldKey)
  const places = new Map(held.map(({ id }, index) => [id, index]))
  const notes = new Map(
    held.map(({ id, window }, index) => [
      id,
      endNote(window, held[index + 1]?.window.from, today)
    ])
  )
  const keys = held.map(heldKey)
  const shifted = useShifted(keys)
  // Nothing here is dragged.
  const dropped = useRef(false)
  const reordered = useReorderedTransition(keys.join(' '), dropped)
  useTakenBack(reordered != null)
  const { moved, resized } = useMovedAround(
    // A card's dates and its note may each take another number of lines, and
    // the error's own line is a card's like.
    new Map([
      ...held.map(
        ({ id, window }) =>
          [id, `${headerText(window, today)}\n${notes.get(id) ?? ''}`] as const
      ),
      [ERROR, error]
    ]),
    shifted,
    // With motion on too: one whose words changed takes no reorder's slide.
    true
  )
  const none = held.length === 0 && empty != null
  const full = held.length >= max
  const locked = disabled || full
  return (
    <View style={styles.editor}>
      {probe !== '' && (
        <Text
          testID="close-probe"
          accessibilityLabel={probe}
          numberOfLines={1}
          style={{ position: 'absolute', top: 0, left: 0, fontSize: 8 }}
        >
          {probe}
        </Text>
      )}
      <Reveal shown={none} gapAfter={gap} layout={none ? moved : undefined}>
        <Text style={styles.empty}>{empty}</Text>
      </Reveal>
      <WindowsSaving.Provider value={saving}>
        <ControlsBusy.Provider value={busy}>
          {cards.entries.map(({ key, item, shown, fresh }) => {
            const index = places.get(key)
            const own = resized.has(key)
            return (
              <WindowRow
                key={key}
                id={key}
                item={item}
                shown={shown}
                fresh={fresh}
                whole={shown && !own ? (moved ?? reordered) : undefined}
                parts={own ? moved : undefined}
                actions={actionsOf(key)}
                gone={cards.gone}
                note={notes.get(key)}
                label={label}
                today={today}
                testID={index == null ? undefined : testID?.(index)}
                locked={disabled}
                openEnded={!requireEnd}
                readOnly={readOnly}
                scrollToKeyboard={scrollToKeyboard}
                minuteStep={minuteStep}
                rows={rows}
              />
            )
          })}
        </ControlsBusy.Provider>
      </WindowsSaving.Provider>
      <Reveal
        resizes
        shown={error !== ''}
        gapAfter={gap}
        layout={error === '' || resized.has(ERROR) ? undefined : moved}
      >
        <CrossFade id={error} hold>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        </CrossFade>
      </Reveal>
      <Reveal shown={full} gapAfter={gap} layout={full ? moved : undefined}>
        <Text style={styles.empty}>{`At most ${max} date windows.`}</Text>
      </Reveal>
      <Moved>
        <CarriedFade id={lockId(locked)}>
          <BluePillButton
            label="Add date window"
            disabled={locked || busy}
            style={!locked && busy && LIT}
            onPress={adding.handleOpen}
          />
        </CarriedFade>
      </Moved>
      {adding.opening > 0 && (
        <DateRangeDialog
          key={adding.opening}
          visible={adding.visible}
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
          onClose={adding.handleClose}
        />
      )}
    </View>
  )
}

/** The error line's key among what may change its own height. */
const ERROR = 'error'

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
