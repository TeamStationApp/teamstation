import { MINUTE_STEP } from '../divisionScheduling'
import {
  addDays,
  divisionWindows,
  fieldWindows,
  intersect,
  mergeIntervals,
  wallInstant,
  weekdayOf
} from '../fieldAvailability'
import { gameCalendarDay } from '../gameTime'
import type { FieldSize } from '../venues'
import { divisionFields } from './divisionZones'
import { firstNonZero } from './score'
import { finishSteps } from './steps'
import type { EngineDivision, EngineInput } from './types'

export const MINUTE = 60_000
export const DAY = 86_400_000
const STEP = MINUTE_STEP * MINUTE

/** The parts of a day the time-of-day balance compares. */
export const MORNING = 0
export const AFTERNOON = 1
export const EVENING = 2

/** Where a game falls on the calendar, in its field's zone. */
export interface GamePoint {
  date: string
  /** Days since 1970-01-01, for spacing. */
  day: number
  /** 0 is Sunday. */
  weekday: number
  /** MORNING, AFTERNOON or EVENING. */
  timeOfDay: number
}

/** A start a division's game could take on a field. */
export interface Slot extends GamePoint {
  /** Its position in the division's slots, earliest first. */
  index: number
  divisionId: string
  fieldId: string
  size: FieldSize
  start: number
  end: number
  /** The other run divisions that need a size this field also sets up as. */
  scarcity: number
  /**
   * Whether it starts a whole number of games (and buffers) after its open
   * time begins, so games on these starts pack the time with no gaps.
   */
  onGrid: boolean
}

/** Time a field is open to a division on one date. */
export interface DivisionWindow {
  fieldId: string
  date: string
  start: number
  end: number
}

/**
 * How a division's field time divides, counted in back-to-back games: by part
 * of the day and by weekday. A team's games are balanced against this mix.
 */
export interface Supply {
  games: number
  timeOfDay: number[]
  weekdays: number[]
}

/** Everything a division can be given: its slots, open time and mix. */
export interface DivisionSlots {
  slots: Slot[]
  windows: DivisionWindow[]
  supply: Supply
}

/** The day number of a calendar date. */
export function dayNumber(date: string): number {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / DAY)
}

/** The first 5-minute step at or after an instant. */
export function alignUp(instant: number): number {
  return Math.ceil(instant / STEP) * STEP
}

/**
 * Reads instants as calendar points in a zone: the zone of the field a game
 * is on, since a division is only dates and each field keeps its own time.
 */
export class LocalClock {
  private readonly cutoffs = new Map<string, [number, number]>()

  /** The part of the day an instant on a date in a zone falls in. */
  timeOfDay(date: string, instant: number, timezone: string): number {
    const key = `${timezone} ${date}`
    let cutoffs = this.cutoffs.get(key)
    if (cutoffs == null) {
      cutoffs = [
        wallInstant(date, '12:00', timezone),
        wallInstant(date, '17:00', timezone)
      ]
      this.cutoffs.set(key, cutoffs)
    }
    return instant < cutoffs[0]
      ? MORNING
      : instant < cutoffs[1]
        ? AFTERNOON
        : EVENING
  }

  /** The calendar point of an instant in a zone. */
  pointOf(instant: number, timezone: string): GamePoint {
    const date = gameCalendarDay(new Date(instant).toISOString(), timezone)
    return this.pointOn(date, instant, timezone)
  }

  /** The calendar point of an instant already known to fall on `date`. */
  pointOn(date: string, instant: number, timezone: string): GamePoint {
    return {
      date,
      day: dayNumber(date),
      weekday: weekdayOf(date),
      timeOfDay: this.timeOfDay(date, instant, timezone)
    }
  }
}

/**
 * The first date a division may still get a game on a field in a zone: its
 * first day, or, once it is under way, that zone's today.
 */
export function firstOpenDate(
  division: EngineDivision,
  notBefore: number,
  timezone: string
): string {
  const today = gameCalendarDay(new Date(notBefore).toISOString(), timezone)
  return today > division.settings.startsOn ? today : division.settings.startsOn
}

/**
 * The time each of a division's fields is open to it, field by field and date
 * by date: what both the field's open time and the division's window hold.
 * A division is only dates, so its days, blackouts and windows are read in
 * the zone of each field, as the field's own hours are, and two fields in
 * different zones each keep their own.
 */
export function* divisionWindowsSteps(
  input: EngineInput,
  division: EngineDivision
): Generator<void, DivisionWindow[]> {
  const { settings } = division
  const blackouts = new Set(settings.blackouts)
  const windows: DivisionWindow[] = []
  for (const field of divisionFields(input.fields, settings)) {
    const { timezone } = field.availability
    for (
      let date = firstOpenDate(division, input.notBefore, timezone);
      date <= settings.endsOn;
      date = addDays(date, 1)
    ) {
      yield
      if (blackouts.has(date)) continue
      const open = divisionWindows(settings.windows, timezone, date)
      if (open.length === 0) continue
      const fieldOpen = fieldWindows(field.availability, date)
      if (fieldOpen.length === 0) continue
      for (const interval of mergeIntervals(intersect(fieldOpen, open))) {
        const start = Math.max(interval.start, input.notBefore)
        if (start >= interval.end) continue
        windows.push({ fieldId: field.id, date, start, end: interval.end })
      }
    }
  }
  return windows
}

/** How many of a division's on-grid slots an open window holds. */
export function gridStarts(
  window: DivisionWindow,
  settings: EngineDivision['settings']
): number {
  const gameMs = settings.gameMinutes * MINUTE
  const stride = gameMs + settings.bufferMinutes * MINUTE
  // A slot starts on a 5-minute step, whatever a game's length.
  let apart = stride
  while (apart % STEP !== 0) apart += stride
  const room = window.end - alignUp(window.start) - gameMs
  return room < 0 ? 0 : Math.floor(room / apart) + 1
}

/**
 * Every start a division's game can take on the run's fields: each field that
 * sets up as its size, each date of the division that isn't a blackout, and
 * every 5-minute step where the whole game fits inside both the field's
 * open time and the division's window (`divisionWindowsSteps`).
 * Zones in use are offset from UTC by whole multiples of five minutes, so a
 * 5-minute step in UTC is one on the wall clock as well.
 */
export function divisionSlots(
  input: EngineInput,
  division: EngineDivision,
  clock: LocalClock
): DivisionSlots {
  return finishSteps(divisionSlotsSteps(input, division, clock))
}

/** `divisionSlots` in steps; a caller that has read the open windows gives them. */
export function* divisionSlotsSteps(
  input: EngineInput,
  division: EngineDivision,
  clock: LocalClock,
  open?: DivisionWindow[]
): Generator<void, DivisionSlots> {
  const { settings } = division
  const gameMs = settings.gameMinutes * MINUTE
  const stride = gameMs + settings.bufferMinutes * MINUTE
  const fields = divisionFields(input.fields, settings)
  const windows =
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Sucrase puts the right side of `??` in a function, where no yield may be.
    open == null ? yield* divisionWindowsSteps(input, division) : open

  const slots: Slot[] = []
  const supply: Supply = {
    games: 0,
    timeOfDay: [0, 0, 0],
    weekdays: [0, 0, 0, 0, 0, 0, 0]
  }
  /** How many other divisions may play on each field. */
  const scarcities = new Map(fields.map(field => [field.id, 0]))
  for (const other of input.divisions)
    if (other.id !== division.id)
      for (const { id } of divisionFields(fields, other.settings))
        scarcities.set(id, scarcities.get(id)! + 1)
  const zones = new Map(
    fields.map(field => [field.id, field.availability.timezone])
  )
  for (const { fieldId, date, start, end } of windows) {
    yield
    const timezone = zones.get(fieldId)!
    const scarcity = scarcities.get(fieldId)!
    const weekday = weekdayOf(date)
    const first = alignUp(start)
    for (let at = first; at + gameMs <= end; at += stride) {
      supply.games++
      supply.timeOfDay[clock.timeOfDay(date, at, timezone)]++
      supply.weekdays[weekday]++
    }
    for (let at = first; at + gameMs <= end; at += STEP)
      slots.push({
        ...clock.pointOn(date, at, timezone),
        index: 0,
        divisionId: division.id,
        fieldId,
        size: settings.fieldSize,
        start: at,
        end: at + gameMs,
        scarcity,
        onGrid: (at - first) % stride === 0
      })
  }

  const fieldOrder = new Map(fields.map((field, i) => [field.id, i]))
  slots.sort((a, b) =>
    firstNonZero(
      a.start - b.start,
      (fieldOrder.get(a.fieldId) ?? 0) - (fieldOrder.get(b.fieldId) ?? 0)
    )
  )
  slots.forEach((slot, i) => {
    slot.index = i
  })
  return { slots, windows, supply }
}
