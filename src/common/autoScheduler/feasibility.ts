import { gameWeekPart, weekPartMaximum } from '../gameWeekPart'
import type { FieldSize } from '../venues'
import type { DivisionContext, RunContext } from './context'
import { DAY, MINUTE, type Slot } from './slots'

/** Something holding a field or a team for a while. */
export interface Hold {
  fieldTimezone?: string
  id: number
  start: number
  end: number
  /** The size a field is set up as for it, when known. */
  size: FieldSize | null
  /** Its division's buffer, for the game that follows it; null outside the run. */
  bufferMs: number | null
}

const NONE: Hold[] = []

/**
 * Holds filed under every UTC day within a day of them, so the holds that
 * can touch a game are all under the day it starts. A game and the gaps
 * around it are always well under a day long.
 */
export class DayBuckets {
  private readonly days = new Map<number, Hold[]>()

  add(hold: Hold): void {
    for (let day = first(hold); day <= last(hold); day++) {
      const list = this.days.get(day)
      if (list == null) this.days.set(day, [hold])
      else list.push(hold)
    }
  }

  remove(hold: Hold): void {
    for (let day = first(hold); day <= last(hold); day++) {
      const list = this.days.get(day)
      if (list == null) continue
      const at = list.findIndex(entry => entry.id === hold.id)
      if (at >= 0) list.splice(at, 1)
    }
  }

  near(instant: number): Hold[] {
    return this.days.get(Math.floor(instant / DAY)) ?? NONE
  }
}

function first(hold: Hold): number {
  return Math.floor((hold.start - DAY) / DAY)
}

function last(hold: Hold): number {
  return Math.floor((hold.end + DAY) / DAY)
}

/** The first id of a placed game's holds; bookings and fixed games use less. */
export const PLACED_ID = 1_000_000_000

export const TeamAvailability = {
  Busy: 0,
  Free: 1,
  ManagerBusy: 2
} as const

/**
 * The hard rules, as an index of what holds each field and team. A game can
 * take a slot when the field is free of bookings and games, with the next
 * game's division buffer kept between them plus the field's size switch time
 * when their sizes differ; when neither team has a booking or game
 * overlapping it; and, in a division that never plays doubleheaders, when
 * neither team already plays that day.
 */
export class Occupancy {
  private readonly fields = new Map<string, DayBuckets>()
  private readonly managers = new Map<string, DayBuckets>()
  private readonly teams = new Map<string, DayBuckets>()
  private readonly dayCounts = new Map<string, Map<number, number>>()
  private readonly weeklyCounts = new Map<string, Map<number, number>>()
  private readonly switchMs = new Map<string, number>()

  constructor(readonly context: RunContext) {
    for (const field of context.input.fields)
      this.switchMs.set(field.id, field.switchMinutes * MINUTE)
    let id = 0
    for (const booking of context.input.bookings) {
      const hold: Hold = {
        id: id++,
        fieldTimezone: booking.fieldTimezone,
        start: booking.start,
        end: booking.end,
        size: booking.size,
        bufferMs: null
      }
      if (booking.holdsManager !== false)
        this.managerHolds(booking.teamIds, hold, true)
      if (booking.managerOnly === true) continue
      // Another league's booking a game may be placed over leaves the field
      // free, as the native engine's soft holds do, so a placement on its
      // time is no broken rule.
      if (booking.fieldId != null && booking.soft !== true)
        this.bucketsOf(this.fields, booking.fieldId).add(hold)
      for (const team of booking.teamIds)
        this.bucketsOf(this.teams, team).add(hold)
    }
    for (const game of context.input.fixed) {
      const division = context.divisionById.get(game.divisionId)
      const hold: Hold = {
        id: id++,
        start: game.start,
        end: game.end,
        size: game.size,
        bufferMs: division?.bufferMs ?? null
      }
      if (game.fieldId != null)
        this.bucketsOf(this.fields, game.fieldId).add(hold)
      this.managerHolds([game.homeTeamId, game.awayTeamId], hold, true)
      for (const team of [game.homeTeamId, game.awayTeamId])
        this.bucketsOf(this.teams, team).add(hold)
      if (division != null) {
        const day = division.clock.pointOf(
          game.start,
          division.zoneOf(game.fieldId)
        ).day
        this.count(this.dayCounts, division, game.homeTeamId, day, 1)
        this.count(this.dayCounts, division, game.awayTeamId, day, 1)
      }
    }
    for (const division of context.divisions)
      for (const { teamIds, point } of division.weeklyGames)
        for (const team of teamIds)
          this.count(this.weeklyCounts, division, team, point.day, 1)
  }

  private managerHolds(teams: string[], hold: Hold, add: boolean): void {
    const managers = this.context.input.headCoaches
    if (managers == null) return
    const seen = new Set<string>()
    for (const team of teams) {
      const manager = managers[team]
      if (manager == null || seen.has(manager)) continue
      seen.add(manager)
      const bucket = this.bucketsOf(this.managers, manager)
      if (add) bucket.add(hold)
      else bucket.remove(hold)
    }
  }

  private bucketsOf(map: Map<string, DayBuckets>, key: string): DayBuckets {
    let buckets = map.get(key)
    if (buckets == null) {
      buckets = new DayBuckets()
      map.set(key, buckets)
    }
    return buckets
  }

  private count(
    counts: Map<string, Map<number, number>>,
    division: DivisionContext,
    team: string,
    day: number,
    by: number
  ): void {
    let days = counts.get(team)
    if (days == null) {
      days = new Map()
      counts.set(team, days)
    }
    const key = division.index * 1_000_000 + day
    days.set(key, (days.get(key) ?? 0) + by)
  }

  /** The team's games that day in the division, fixed and placed. */
  gamesOn(division: DivisionContext, team: string, day: number): number {
    return this.dayCounts.get(team)?.get(division.index * 1_000_000 + day) ?? 0
  }

  /** Whether the field is free for the slot, buffers and switch time kept. */
  fieldFits(division: DivisionContext, slot: Slot): boolean {
    const buckets = this.fields.get(slot.fieldId)
    if (buckets == null) return true
    const switchMs = this.switchMs.get(slot.fieldId) ?? 0
    for (const hold of buckets.near(slot.start)) {
      const switching =
        hold.size != null && hold.size !== slot.size ? switchMs : 0
      const before = division.bufferMs + switching
      const after = (hold.bufferMs ?? division.bufferMs) + switching
      if (hold.start < slot.end + after && slot.start < hold.end + before)
        return false
    }
    return true
  }

  /** Keep a manager-only conflict distinct from a team's own commitments. */
  teamAvailability(
    division: DivisionContext,
    team: string,
    slot: Slot
  ): number {
    const buckets = this.teams.get(team)
    if (buckets != null)
      for (const hold of buckets.near(slot.start))
        if (
          (hold.fieldTimezone === undefined ||
            hold.fieldTimezone === division.zoneOf(slot.fieldId)) &&
          hold.start < slot.end &&
          slot.start < hold.end
        )
          return TeamAvailability.Busy
    if (
      division.division.settings.doubleheaders === 'never' &&
      this.gamesOn(division, team, slot.day) > 0
    )
      return TeamAvailability.Busy
    const manager = this.context.input.headCoaches?.[team]
    if (
      manager != null &&
      this.managers
        .get(manager)
        ?.near(slot.start)
        .some(hold => hold.start < slot.end && slot.start < hold.end) === true
    )
      return TeamAvailability.ManagerBusy
    const portion = gameWeekPart(slot.day)
    let count = 0
    for (let day = portion.first; day <= portion.last; day++)
      count +=
        this.weeklyCounts.get(team)?.get(division.index * 1_000_000 + day) ?? 0
    if (count >= weekPartMaximum(division.division.settings, portion.part))
      return TeamAvailability.Busy
    return TeamAvailability.Free
  }

  teamFits(division: DivisionContext, team: string, slot: Slot): boolean {
    return this.teamAvailability(division, team, slot) === TeamAvailability.Free
  }

  /** Whether a game between the two teams can take the slot. */
  fits(
    division: DivisionContext,
    homeTeamId: string,
    awayTeamId: string,
    slot: Slot
  ): boolean {
    return (
      this.fieldFits(division, slot) &&
      this.teamFits(division, homeTeamId, slot) &&
      this.teamFits(division, awayTeamId, slot)
    )
  }

  private holdOf(id: number, division: DivisionContext, slot: Slot): Hold {
    return {
      id: PLACED_ID + id,
      start: slot.start,
      end: slot.end,
      size: slot.size,
      bufferMs: division.bufferMs
    }
  }

  /** Records a placed game; `id` is its index among the run's games. */
  place(
    id: number,
    division: DivisionContext,
    homeTeamId: string,
    awayTeamId: string,
    slot: Slot
  ): void {
    const hold = this.holdOf(id, division, slot)
    this.managerHolds([homeTeamId, awayTeamId], hold, true)
    this.bucketsOf(this.fields, slot.fieldId).add(hold)
    this.bucketsOf(this.teams, homeTeamId).add(hold)
    this.bucketsOf(this.teams, awayTeamId).add(hold)
    for (const counts of [this.dayCounts, this.weeklyCounts]) {
      this.count(counts, division, homeTeamId, slot.day, 1)
      this.count(counts, division, awayTeamId, slot.day, 1)
    }
  }

  /** Takes a placed game back out. */
  unplace(
    id: number,
    division: DivisionContext,
    homeTeamId: string,
    awayTeamId: string,
    slot: Slot
  ): void {
    const hold = this.holdOf(id, division, slot)
    this.managerHolds([homeTeamId, awayTeamId], hold, false)
    this.bucketsOf(this.fields, slot.fieldId).remove(hold)
    this.bucketsOf(this.teams, homeTeamId).remove(hold)
    this.bucketsOf(this.teams, awayTeamId).remove(hold)
    for (const counts of [this.dayCounts, this.weeklyCounts]) {
      this.count(counts, division, homeTeamId, slot.day, -1)
      this.count(counts, division, awayTeamId, slot.day, -1)
    }
  }
}
