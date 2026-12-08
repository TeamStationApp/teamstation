import { divisionZones } from '../../common/autoScheduler/divisionZones'
import type { PlannedGame } from '../../common/autoScheduler/types'
import { badRequest } from '../../common/errors'
import { gameCalendarDay } from '../../common/gameTime'
import { fieldSizeLabel } from '../../common/venues'
import { type Holding, type RuleContext, ruleProblem } from './rules'
import type { Snapshot } from './snapshot'

// The hard rules an admin's added games and a publication's games are
// checked by, against what holds the run's fields and teams.

/** The hard rules' context for a snapshot's fields and divisions. */
export function ruleContext(
  snap: Snapshot,
  others: RuleContext['others'],
  headCoaches?: Record<string, string>
): RuleContext {
  return {
    headCoaches,
    fields: new Map(
      snap.engine.fields.map(field => [
        field.id,
        {
          name: field.name,
          venueName: field.venueName,
          sizes: field.sizes,
          availability: field.availability,
          switchMs: field.switchMinutes * 60000
        }
      ])
    ),
    divisions: new Map(
      snap.engine.divisions.map(division => [
        division.id,
        {
          fieldIds: division.settings.fieldIds ?? [],
          bufferMinutes: division.settings.bufferMinutes,
          doubleheaders: division.settings.doubleheaders,
          maxGamesOnWeekdays: division.settings.maxGamesOnWeekdays,
          maxGamesOnWeekend: division.settings.maxGamesOnWeekend,
          fallback: {
            size: division.settings.fieldSize,
            zone: divisionZones(snap.engine.fields, division.settings)[0]
          }
        }
      ])
    ),
    others
  }
}

/** A game, fixed or placed, as the hard rules see it. */
export function holdingOf(game: PlannedGame): Holding {
  return {
    key: game.key,
    fieldId: game.fieldId,
    size: game.size,
    teamIds: [game.homeTeamId, game.awayTeamId],
    divisionId: game.divisionId,
    start: Date.parse(game.startAt),
    end: Date.parse(game.endAt)
  }
}

/**
 * Checks an added game against the hard rules the engine places games by,
 * among the given other games, and says what is wrong with it: it is still
 * to come, within its division's dates on its field's local calendar, in the
 * division's field size, and between two of the division's teams.
 */
export function requireKeepsRules(
  snap: Snapshot,
  game: PlannedGame,
  others: Holding[],
  now: Date,
  headCoaches?: Record<string, string>,
  weeklyOthers?: Holding[]
): void {
  const division = snap.engine.divisions.find(
    each => each.id === game.divisionId
  )
  if (division == null) throw badRequest('Choose a division of this run')
  if (Date.parse(game.startAt) <= now.getTime())
    throw badRequest('Choose a time still to come')
  const field = snap.engine.fields.find(each => each.id === game.fieldId)
  const day = gameCalendarDay(
    game.startAt,
    field?.availability.timezone ?? 'UTC'
  )
  if (day < division.settings.startsOn || day > division.settings.endsOn)
    throw badRequest(`Choose a day within ${division.name}’s dates`)
  if (game.size !== division.settings.fieldSize)
    throw badRequest(
      `${division.name} plays on ${fieldSizeLabel(division.settings.fieldSize)} fields`
    )
  const teams = new Set([...division.participants, ...division.exhibitionTeams])
  if (!teams.has(game.homeTeamId) || !teams.has(game.awayTeamId))
    throw badRequest(`Choose two of ${division.name}’s teams`)
  const problem = ruleProblem(
    {
      ...holdingOf(game),
      fieldId: game.fieldId,
      size: game.size,
      divisionId: game.divisionId
    },
    { ...ruleContext(snap, others, headCoaches), weeklyOthers }
  )
  if (problem != null) throw badRequest(problem)
}
