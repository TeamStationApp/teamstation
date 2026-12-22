import { subtractIntervals, timedBlackoutIntervals } from '../blackouts'
import { addDays } from '../calendarDates'
import {
  fieldWindows,
  type Interval,
  mergeIntervals,
  weekdayOf
} from '../fieldAvailability'
import { gameCalendarDay } from '../gameTime'
import { checkPracticeHorizon, type PracticeBlock } from '../practiceSettings'
import { wallTimeIntervals } from '../zoneOffsets'
import type { PracticeInput, PracticeShortfall } from './types'

export interface Slot extends Interval {
  date: string
  timezone: string
  weekday: number
  minute: number
  fieldId: string
}

/** Local dates, fields and starts to validate for one division. */
export type SubmittedPracticeDates = Map<string, Map<string, Set<number>>>

export interface PracticeWeek {
  division: PracticeInput['divisions'][number]
  block: PracticeBlock
  weekOf: string
  part: PracticeShortfall['part']
  wanted: number
  dates: number
  blackouts: number
  slots: Slot[]
  scheduled: Map<string, number>
}

/** Each key owns sorted disjoint intervals. A hold finishing at a start leaves that start free. */
export class BusyTimes {
  private readonly intervals = new Map<string, Interval[]>()

  private firstEndingAfter(list: Interval[], start: number): number {
    let left = 0
    let right = list.length
    while (left < right) {
      const middle = Math.floor((left + right) / 2)
      if (list[middle].end <= start) left = middle + 1
      else right = middle
    }
    return left
  }

  free(key: string, start: number, end: number): boolean {
    return this.meeting(key, start, end) === undefined
  }

  /** The first held interval that overlaps this time, if any does. */
  meeting(key: string, start: number, end: number): Interval | undefined {
    const list = this.intervals.get(key)
    if (list === undefined) return undefined
    const next = list[this.firstEndingAfter(list, start)]
    return next === undefined || next.start >= end ? undefined : next
  }

  add(key: string, start: number, end: number): void {
    let list = this.intervals.get(key)
    if (list === undefined) {
      list = []
      this.intervals.set(key, list)
    }
    const first = this.firstEndingAfter(list, start)
    let last = first
    while (last < list.length && list[last].start < end) {
      start = Math.min(start, list[last].start)
      end = Math.max(end, list[last].end)
      last++
    }
    list.splice(first, last - first, { start, end })
  }
}

/** One practice slot the build holds: whose it is and how many teams are in it. */
export interface HeldSlot {
  divisionId: string
  fieldId: string
  end: number
  teams: number
}

/**
 * Times held for each key (a field, or a head coach): those that close it
 * whole, and the practice slots of the divisions a build places, which teams of
 * that division may share. The slots on one key never overlap one another
 * except as the same slot, so the one interval a time meets, found by binary
 * search, says whether it is that very slot.
 */
export class SlotHolds {
  private readonly closed = new BusyTimes()
  private readonly slots = new BusyTimes()
  /** Each key's slots by start. */
  private readonly held = new Map<string, Map<number, HeldSlot>>()

  /** Holds this time whole: nothing may share it. */
  close(key: string, start: number, end: number): void {
    this.closed.add(key, start, end)
  }

  /**
   * Counts one more team of `divisionId` in the slot on `fieldId`. A time that
   * meets another slot, or the same one of another division or field, closes
   * the key whole instead.
   */
  hold(
    key: string,
    start: number,
    end: number,
    divisionId: string,
    fieldId: string
  ): void {
    const met = this.slots.meeting(key, start, end)
    if (met === undefined) {
      this.slots.add(key, start, end)
      let starts = this.held.get(key)
      if (starts === undefined) {
        starts = new Map()
        this.held.set(key, starts)
      }
      starts.set(start, { divisionId, fieldId, end, teams: 1 })
      return
    }
    const slot = this.held.get(key)?.get(start)
    if (
      met.start === start &&
      met.end === end &&
      slot?.divisionId === divisionId &&
      slot.fieldId === fieldId
    )
      slot.teams++
    else this.close(key, start, end)
  }

  /**
   * What this time on `key` meets: `undefined` when nothing holds any of it,
   * the slot when it is exactly a held slot and nothing closes it, and `null`
   * when it is closed.
   */
  meets(key: string, start: number, end: number): HeldSlot | null | undefined {
    if (!this.closed.free(key, start, end)) return null
    const met = this.slots.meeting(key, start, end)
    if (met === undefined) return undefined
    if (met.start !== start || met.end !== end) return null
    return this.held.get(key)!.get(start)!
  }
}

/** A division, and the date window of its own that a slot falls in. */
export type SlotWindow = Pick<PracticeWeek, 'division' | 'block'>

/**
 * Whether a team of the window's division may join a slot its division's
 * teams hold: up to the window's share.
 */
export function joinable(
  slot: HeldSlot,
  { division, block }: SlotWindow
): boolean {
  return slot.divisionId === division.id && slot.teams < 1 + block.shareTeams
}

/**
 * Whether a team of the window's division may practice on this field at this
 * time: nothing holds it, or it is a slot of the division with room for one
 * more.
 */
export function fieldFree(
  fields: SlotHolds,
  window: SlotWindow,
  fieldId: string,
  start: number,
  end: number
): boolean {
  const slot = fields.meets(fieldId, start, end)
  return slot === undefined || (slot !== null && joinable(slot, window))
}

const STEP = 30 * 60_000

function* blockMondays(
  first: string,
  until: string,
  requested?: string[]
): Generator<string> {
  if (requested != null) {
    for (const monday of requested)
      if (monday >= first && monday <= until) yield monday
    return
  }
  for (let monday = first; monday <= until; monday = addDays(monday, 7))
    yield monday
}

/** Generate a block's local grid once, independently of the number of teams seeking practices. */
export function* practiceWeekSteps(
  input: PracticeInput,
  fieldsBusy: SlotHolds,
  submitted?: Map<string, SubmittedPracticeDates>
): Generator<void, PracticeWeek[]> {
  const weeks: PracticeWeek[] = []
  const fields = new Map(input.fields.map(field => [field.id, field]))
  const openings = new Map<string, Interval[]>()
  const formatters = new Map<string, Intl.DateTimeFormat>()
  function localMinute(start: number, timezone: string): number {
    let format = formatters.get(timezone)
    if (format === undefined) {
      format = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      })
      formatters.set(timezone, format)
    }
    const time = format.format(start)
    return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
  }
  function openingsNear(
    field: PracticeInput['fields'][number],
    day: string
  ): Interval[] {
    const key = field.id + '/' + day
    let open = openings.get(key)
    if (open === undefined) {
      open = mergeIntervals(
        [-1, 0, 1].flatMap(offset =>
          fieldWindows(field.availability, addDays(day, offset))
        )
      )
      openings.set(key, open)
    }
    return open
  }
  for (const division of input.divisions) {
    const requestedDates = submitted?.get(division.id)
    if (submitted != null && requestedDates == null) continue
    if (submitted == null) checkPracticeHorizon(division.settings.blocks)
    const mondays =
      requestedDates == null
        ? undefined
        : [
            ...new Set(
              [...requestedDates.keys()].map(day =>
                addDays(day, -((weekdayOf(day) + 6) % 7))
              )
            )
          ].sort()
    const today = gameCalendarDay(
      new Date(input.notBefore).toISOString(),
      division.timezone
    )
    const selected = [...new Set(division.settings.fieldIds)]
      .sort()
      .flatMap(id => {
        const field = fields.get(id)
        return field === undefined ? [] : [field]
      })
    const closed = new Set(division.settings.blackouts)
    for (const block of division.settings.blocks) {
      const duration = block.practiceMinutes * 60_000
      const hours = new Map(block.hours.map(h => [h.weekday, h]))
      const firstMonday = addDays(
        block.from,
        -((weekdayOf(block.from) + 6) % 7)
      )
      for (const weekOf of blockMondays(firstMonday, block.until, mondays)) {
        yield
        for (const part of ['weekdays', 'weekend'] as const) {
          const wanted =
            part === 'weekdays'
              ? block.weekdayPractices
              : block.weekendPractices
          if (wanted === 0) continue
          const first = addDays(weekOf, part === 'weekdays' ? 0 : 5)
          const last = addDays(weekOf, part === 'weekdays' ? 4 : 6)
          if (
            last < today ||
            block.until < today ||
            last < block.from ||
            first > block.until
          )
            continue
          // Device search visits all dates. Server validation generates only submitted slots.
          if (requestedDates != null) {
            let requested = false
            for (let day = first; day <= last; day = addDays(day, 1)) {
              if (requestedDates.has(day)) {
                requested = true
                break
              }
            }
            if (!requested) continue
          }
          const scheduled = new Map<string, number>()
          for (const [teamId, dates] of Object.entries(
            division.practiceDates ?? {}
          )) {
            scheduled.set(
              teamId,
              dates.filter(
                date =>
                  date >= first &&
                  date <= last &&
                  date >= block.from &&
                  date <= block.until
              ).length
            )
          }
          const week: PracticeWeek = {
            division,
            block,
            weekOf,
            part,
            wanted,
            dates: 0,
            blackouts: 0,
            slots: [],
            scheduled
          }
          weeks.push(week)
          for (
            let offset = part === 'weekdays' ? 0 : 5;
            offset < (part === 'weekdays' ? 5 : 7);
            offset++
          ) {
            const date = addDays(weekOf, offset)
            if (date < block.from || date > block.until) continue
            const requestedFields = requestedDates?.get(date)
            if (requestedDates != null && requestedFields == null) continue
            week.dates++
            if (closed.has(date)) {
              week.blackouts++
              continue
            }
            const weekday = (offset + 1) % 7
            const day = hours.get(weekday)
            if (day === undefined) continue
            const open = wallTimeIntervals(
              date,
              day.start,
              day.end,
              division.timezone
            )
            if (open.length === 0) continue
            const startOfHours = open[0].start
            const endOfHours = open[open.length - 1].end
            const allowed = subtractIntervals(
              open,
              timedBlackoutIntervals(
                division.settings.timedBlackouts,
                division.timezone,
                date
              )
            )
            const near: Interval[][] = []
            const dayFields =
              requestedFields == null
                ? selected
                : selected.filter(field => requestedFields.has(field.id))
            for (const field of dayFields) {
              yield
              near.push(
                openingsNear(
                  field,
                  gameCalendarDay(
                    new Date(startOfHours).toISOString(),
                    field.availability.timezone
                  )
                )
              )
            }
            for (
              let start = startOfHours;
              start + duration <= endOfHours;
              start += STEP
            ) {
              const end = start + duration
              if (
                start < input.notBefore ||
                !allowed.some(span => span.start <= start && end <= span.end)
              )
                continue
              const minute = localMinute(start, division.timezone)
              for (let index = 0; index < dayFields.length; index++) {
                if (index % 128 === 0) yield
                const fieldId = dayFields[index].id
                if (
                  requestedFields != null &&
                  !requestedFields.get(fieldId)!.has(start)
                )
                  continue
                if (
                  near[index].some(
                    span => span.start <= start && end <= span.end
                  ) &&
                  fieldFree(fieldsBusy, week, fieldId, start, end)
                ) {
                  week.slots.push({
                    fieldId,
                    start,
                    end,
                    date,
                    timezone: division.timezone,
                    weekday,
                    minute
                  })
                }
              }
            }
          }
        }
      }
    }
  }
  return weeks.sort((a, b) => {
    if (a.weekOf !== b.weekOf) return a.weekOf < b.weekOf ? -1 : 1
    if (a.division.id !== b.division.id)
      return a.division.id < b.division.id ? -1 : 1
    if (a.block.from !== b.block.from)
      return a.block.from < b.block.from ? -1 : 1
    return a.part.localeCompare(b.part, 'en')
  })
}
