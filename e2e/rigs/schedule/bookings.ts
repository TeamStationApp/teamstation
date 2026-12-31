import type { PlannedGame } from '../../../src/common/autoScheduler/types'
import {
  displacedBy,
  type DisplacementCause
} from '../../../src/common/practiceScheduler/planned'
import type { PlannedPractice } from '../../../src/common/practiceScheduler/types'
import type {
  AddedGame,
  SchedulePreview
} from '../../../src/common/schedulePreviews'
import { wallInstant, wallTimeOf } from '../../../src/common/weeklyHours'

/** What holds a field and its teams for a time: a game or a practice. */
export interface Booking {
  id: string
  teamIds: string[]
  /** Null for one with no field, which holds its teams alone. */
  fieldId: string | null
  start: number
  end: number
}

export const bookedGame = (
  game: Pick<
    PlannedGame,
    'homeTeamId' | 'awayTeamId' | 'fieldId' | 'startAt' | 'endAt'
  > & { key?: string }
): Booking => ({
  id: game.key ?? 'game',
  teamIds: [game.homeTeamId, game.awayTeamId],
  fieldId: game.fieldId,
  start: Date.parse(game.startAt),
  end: Date.parse(game.endAt)
})

export const bookedPractice = (practice: PlannedPractice): Booking => ({
  id: practice.key,
  teamIds: [practice.teamId],
  fieldId: practice.fieldId,
  start: Date.parse(practice.startAt),
  end: Date.parse(practice.endAt)
})

/** The pairs of two lists that are on one field, or have one team, at one time. */
export function meetings(
  some: readonly Booking[],
  others: readonly Booking[]
): string[] {
  return some.flatMap(a =>
    others
      .filter(
        b =>
          a.id !== b.id &&
          a.start < b.end &&
          b.start < a.end &&
          ((a.fieldId !== null && a.fieldId === b.fieldId) ||
            a.teamIds.some(team => b.teamIds.includes(team)))
      )
      .map(b => `${a.id} meets ${b.id}`)
  )
}

/** A game for Add game, and the one practice it takes the place of. */
export interface GameOver {
  game: AddedGame
  /** Its date and start on its field, for the sheet's own dialogs. */
  date: string
  time: string
  practice: PlannedPractice
}

/** The world's weekday evenings on its fields, in minutes after midnight. */
const EVENING = { from: 17 * 60, until: 21 * 60 }

/**
 * A weekday game of a division that takes the place of one practice of an
 * option, for this cause, and of nothing else: it meets none of the option's
 * games or `games`. For a practice of one of its own teams that day, it is
 * later on that day.
 */
export function gameOver(
  preview: SchedulePreview,
  option: number,
  divisionId: string,
  cause: Exclude<DisplacementCause, 'coach'>,
  games: readonly AddedGame[] = []
): GameOver {
  const division = preview.divisions.find(({ id }) => id === divisionId)
  const shown = preview.options[option]
  if (division === undefined || shown?.practices === undefined)
    throw new Error('The preview has no practices of this division')
  const gone = new Set(preview.edits.displacedPracticeKeys ?? [])
  const practices = shown.practices.filter(({ key }) => !gone.has(key))
  const context = {
    buffers: Object.fromEntries(
      preview.divisions.map(({ id, bufferMinutes }) => [id, bufferMinutes ?? 0])
    ),
    fieldZones: Object.fromEntries(
      // One that only practices use has its days in its own zone too.
      [...preview.fields, ...(preview.practiceFields ?? [])].map(
        ({ id, timezone }) => [id, timezone]
      )
    ),
    sharedCoaches: preview.sharedCoaches ?? []
  }
  const played = [...shown.games, ...preview.edits.addedGames, ...games].map(
    bookedGame
  )
  const teams = division.participants
  const size = shown.games.find(each => each.divisionId === divisionId)?.size
  if (size === undefined) throw new Error('The division plays no games')
  for (const practice of practices)
    for (const field of preview.fields) {
      const date = new Date(practice.startAt).toLocaleDateString('sv-SE', {
        timeZone: field.timezone
      })
      const homes =
        cause === 'sameDay'
          ? teams.filter(id => id === practice.teamId)
          : teams.filter(id => id !== practice.teamId)
      for (
        let minutes = EVENING.from;
        minutes + division.gameMinutes <= EVENING.until;
        minutes += 30
      ) {
        const time = wallTimeOf(minutes)
        const start = wallInstant(date, time, field.timezone)
        if (cause === 'sameDay' && start < Date.parse(practice.endAt)) continue
        for (const homeTeamId of homes)
          for (const awayTeamId of teams) {
            if (awayTeamId === homeTeamId || awayTeamId === practice.teamId)
              continue
            const game: AddedGame = {
              divisionId,
              homeTeamId,
              awayTeamId,
              exhibition: false,
              fieldId: field.id,
              size,
              startAt: new Date(start).toISOString(),
              endAt: new Date(
                start + division.gameMinutes * 60_000
              ).toISOString()
            }
            const displaced = displacedBy(game, practices, context)
            if (
              displaced.length === 1 &&
              displaced[0].cause === cause &&
              displaced[0].practice.key === practice.key &&
              meetings([bookedGame(game)], played).length === 0
            )
              return { game, date, time, practice }
          }
      }
    }
  throw new Error(`No game takes the place of one practice alone: ${cause}`)
}

/**
 * Another game over one practice, once `first` is added: on another day, as
 * the day tells the two games' boxes apart where their teams are the same.
 */
export function gameOverNext(
  preview: SchedulePreview,
  option: number,
  divisionId: string,
  first: GameOver
): GameOver {
  const { fields, edits, options } = preview
  const field = fields.find(({ id }) => id === first.game.fieldId)
  const thatDay = (options[option].practices ?? []).filter(
    ({ startAt }) =>
      new Date(startAt).toLocaleDateString('sv-SE', {
        timeZone: field?.timezone
      }) === first.date
  )
  const others: SchedulePreview = {
    ...preview,
    edits: { ...edits, displacedPracticeKeys: thatDay.map(({ key }) => key) }
  }
  return gameOver(others, option, divisionId, 'overlap', [first.game])
}

/**
 * The hours two divisions' practices of an hour keep on the world's weekdays,
 * so that `gameOver` finds a game for each cause whatever schedule is built.
 * The first division has one start an evening on each of the two fields, and
 * the second the one after it. So:
 *
 * - At most two of the first's five teams practice on a day, and three or
 *   more, two to play a game and one to spare, do not.
 * - `overlap`: a game at 6:30 PM meets the second division's practice on its
 *   field and keeps its quarter hour clear of the first's; where there is
 *   none, a game at 5 PM meets the first's alone.
 * - `sameDay`: at 7:30 PM, a quarter hour and more after every practice, a
 *   team that practiced can play one that did not, on either field.
 * - A week has ten starts for each division's five or six teams, so every
 *   practice is placed, and one a game displaced has another start.
 *
 * The world's own games are on Saturdays, so none is in the way.
 */
export const PAIRED_EVENINGS = [
  ['17:00', '18:00'],
  ['18:00', '19:00']
].map(([start, end]) =>
  [1, 2, 3, 4, 5].map(weekday => ({ weekday, start, end }))
)
