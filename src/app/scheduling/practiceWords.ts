import { monthDay } from '../../common/calendarDates'
import { compareText } from '../../common/nameOrder'
import type { PracticeBookedOver } from '../../common/practicePreviews'
import type { DisplacementCause } from '../../common/practiceScheduler/planned'
import type {
  PlannedPractice,
  PracticeShortfall
} from '../../common/practiceScheduler/types'
import type { SharedCoaches } from '../../common/schedulePreviews'

const REASONS: Record<PracticeShortfall['cause'], string> = {
  blackout: 'all dates blacked out',
  teamBusy: 'team or head coach busy',
  noFieldTime: 'no field time'
}

/** Why a team is short of practices. Those a stopped build left say so. */
export function shortfallReason({
  cause,
  timeLimit
}: Pick<PracticeShortfall, 'cause' | 'timeLimit'>): string {
  return timeLimit === true
    ? 'stopped at the build’s time limit'
    : REASONS[cause]
}

/** Whose booking a practice sits on, where no free or shared time was left. */
export function bookedOverWords({ league, kind }: PracticeBookedOver): string {
  return `Booked over ${league}’s ${kind}`
}

const plural = (count: number, one: string): string =>
  `${count} ${one}${count === 1 ? '' : 's'}`

/** "12 games and 30 practices", a kind with none left out. */
export function bothKinds(
  games: number,
  practices: number,
  game = 'game'
): string {
  return [
    ...(games > 0 ? [plural(games, game)] : []),
    ...(practices > 0 ? [plural(practices, 'practice')] : [])
  ].join(' and ')
}

/**
 * What a build whose practices broke says, with the published practices that
 * go once it is published. One already published has nothing left to choose.
 */
export function failedPracticesLine(open: boolean, replacing: number): string {
  return [
    'The practices could not be built.',
    ...(open && replacing > 0
      ? [
          `Publishing this option removes ${plural(replacing, 'published practice')} and puts none in ${replacing === 1 ? 'its' : 'their'} place.`
        ]
      : []),
    ...(open ? ['You can publish the games, or build again.'] : [])
  ].join(' ')
}

/**
 * What Recalculate leaves alone as it places a rejected game again. Where the
 * preview has practices, one in that game's way gives its time up to it.
 */
export function restStays(hasPractices: boolean): string {
  return hasPractices
    ? 'the other games stay, and a practice in the way may move.'
    : 'everything else stays.'
}

/** What the edits of an option leave for Recalculate; empty for nothing. */
export function leftOverLine(
  rejected: number,
  displaced: number,
  hasPractices: boolean
): string {
  return [
    ...(rejected > 0
      ? [
          `${plural(rejected, 'game')} rejected. Recalculate to place them again; ${restStays(hasPractices)}`
        ]
      : []),
    ...(displaced > 0
      ? [
          `${plural(displaced, 'practice')} left the schedule for a changed game. Recalculate places ${displaced === 1 ? 'it' : 'them'} again.`
        ]
      : [])
  ].join(' ')
}

/**
 * A line for each practice a game would take off the schedule, by its cause.
 * Its key carries its words.
 */
export function displacementLines(
  displaced: ReadonlyArray<{
    practice: PlannedPractice
    cause: DisplacementCause
  }>,
  game: { homeTeamId: string; awayTeamId: string },
  {
    sharedCoaches,
    team,
    time
  }: {
    sharedCoaches: readonly SharedCoaches[]
    team: (id: string) => string
    time: (practice: PlannedPractice) => string
  }
): Array<{ key: string; text: string }> {
  const startOf: Record<DisplacementCause, (p: PlannedPractice) => string> = {
    overlap: practice =>
      `This game overlaps an existing practice: ${team(practice.teamId)}, ${time(practice)}.`,
    sameDay: practice =>
      `${team(practice.teamId)} already practice that day, ${time(practice)}.`,
    coach: practice => {
      // The game's team whose head coach the practicing team has too.
      const coached = [game.homeTeamId, game.awayTeamId].find(id =>
        sharedCoaches.some(
          ({ divisionIds, teams }) =>
            divisionIds.includes(practice.divisionId) &&
            teams.some(
              list => list.includes(id) && list.includes(practice.teamId)
            )
        )
      )
      return `The head coach of ${team(coached ?? game.homeTeamId)} is at an existing practice then: ${team(practice.teamId)}, ${time(practice)}.`
    }
  }
  return displaced.map(({ practice, cause }) => {
    const text = `${startOf[cause](practice)} Adding it takes the practice off this schedule.`
    return { key: `${practice.key} ${text}`, text }
  })
}

/** What one team of a division is short of, for one reason. */
export interface ShortfallLine {
  key: string
  text: string
  why: string
}

/**
 * A line for each team of a division and reason, with all its weeks and how
 * many practices they are short, the most short first: "Rays, 10U: 12
 * practices short in 9 weeks, Apr 6 to Jun 1." and "Why: no field time."
 */
export function shortfallLines(
  shortfalls: readonly PracticeShortfall[],
  names: {
    team: (id: string) => string
    division: (id: string) => string
  }
): ShortfallLine[] {
  const lines = new Map<
    string,
    { who: string; reason: string; short: number; weeks: Set<string> }
  >()
  for (const shortfall of shortfalls) {
    const { divisionId, teamId, weekOf, wanted, placed } = shortfall
    const reason = shortfallReason(shortfall)
    const key = JSON.stringify([divisionId, teamId, reason])
    let line = lines.get(key)
    if (line === undefined) {
      const who = `${names.team(teamId)}, ${names.division(divisionId)}`
      line = { who, reason, short: 0, weeks: new Set() }
      lines.set(key, line)
    }
    line.short += wanted - placed
    line.weeks.add(weekOf)
  }
  return [...lines]
    .sort(([, a], [, b]) =>
      a.short === b.short
        ? compareText(`${a.who} ${a.reason}`, `${b.who} ${b.reason}`)
        : b.short - a.short
    )
    .map(([key, { who, reason, short, weeks }]) => {
      const inOrder = [...weeks].sort()
      const first = monthDay(inOrder[0])
      const when =
        inOrder.length === 1
          ? `the week of ${first}`
          : `${inOrder.length} weeks, ${first} to ${monthDay(inOrder.at(-1)!)}`
      return {
        key,
        text: `${who}: ${plural(short, 'practice')} short in ${when}.`,
        why: `Why: ${reason}.`
      }
    })
}
