import type { Insertable, Kysely } from 'kysely'

import type { PlannedGame } from '../../common/autoScheduler/types'
import { gone, unavailable } from '../../common/errors'
import type { GameProposal } from '../../common/gameApprovals'
import type { Actor } from '../auth/sessions'
import type { Database, SchedulePreviewGamesTable } from '../db/database'
import { runsOf } from '../db/runs'
import type { Clock, StoredRequest } from '../groups/requests'
import {
  type CrossoverFiling,
  proposeGame,
  proposeGames
} from '../schedule/gameApprovals'
import { type Tallies, tally } from './cancel'
import { type Crossover, crossoversOf } from './placementChecks'
import type { Snapshot } from './snapshot'

/**
 * Older apps cannot send notices or release a scheduler's held approvals, and
 * those from before a schedule had practices do not show the ones they would
 * publish.
 */
export function requireScheduleSendSupport(supported: boolean): void {
  if (!supported)
    throw gone(
      'Update the app or open TeamStation on the web to publish. Then choose Send notifications in the Auto-Scheduler to notify teams and release approval requests.'
    )
}

/**
 * Older apps build with an engine that requires exhibition input and reads
 * no other league's, or place no practices: they are refused a preparation
 * rather than sent input they would misread.
 */
export function requireRunInputSupport(supported: boolean): void {
  if (!supported)
    throw gone(
      'Update the app or open TeamStation on the web to build schedules.'
    )
}

/** How `proposePlanned` proposes a preview's games. */
export interface ProposeOptions {
  /**
   * Each game through `proposeGame`, one after another, rather than all of
   * them through `proposeGames`: the same outcome in many more statements.
   * The batched path is tested against it.
   */
  oneByOne?: boolean
}

/**
 * Proposes a preview's games, each as its division, through the same approval
 * rules as any game: the rules decide whether it is on the schedule at once
 * or waits for a team's approval. Each game proposed gets its
 * `schedule_preview_games` row; a game that already has one was proposed
 * before and is skipped, so a retry makes no duplicates. A crossover is
 * filed in its home team's division with the away team's beside it, counts
 * in both where the run says so, and is an exhibition where its group is;
 * one placed again is filed as it was before.
 */
export async function proposePlanned(
  trx: Kysely<Database>,
  actor: Actor,
  previewId: string,
  snap: Snapshot,
  games: PlannedGame[],
  clock: Clock,
  tallies: Tallies,
  options: ProposeOptions = {}
): Promise<void> {
  if (games.length === 0) return
  // The same gate as the game proposal routes.
  const ready = await trx
    .selectFrom('system_settings')
    .select('value')
    .where('key', '=', 'creation.hierarchyReady')
    .executeTakeFirst()
  if (ready?.value !== true)
    throw unavailable(
      'A node administrator must finish organization setup before scheduling approved games'
    )
  const done = new Set(
    (
      await trx
        .selectFrom('schedule_preview_games')
        .select('game_key')
        .where('preview_id', '=', previewId)
        .execute()
    ).map(row => row.game_key)
  )
  const proposing = games.filter(game => !done.has(game.key))
  const crossoverOf = crossoversOf(snap)
  const zoneOf = new Map(
    snap.engine.fields.map(field => [field.id, field.availability.timezone])
  )
  const crossovers = proposing.map(crossoverOf)
  const filings = proposing.map((game, i): CrossoverFiling | null => {
    const earlier = snap.crossings?.[game.key]
    if (earlier != null) return earlier
    const crossover = crossovers[i]
    return crossover == null
      ? null
      : {
          crossDivisionId: crossover.divisionId,
          countsInBoth: snap.run?.countInBoth === true
        }
  })
  const bodies = proposing.map((game, i) =>
    proposalOf(
      previewId,
      game,
      // A game is shown in its field's zone, the zone it was placed in.
      zoneOf.get(game.fieldId) ?? 'UTC',
      crossovers[i]
    )
  )
  const context = {
    schedulePreviewId: previewId,
    hold: true,
    crossovers: new Map(
      filings.flatMap((filing, i): Array<[string, CrossoverFiling]> =>
        filing == null ? [] : [[bodies[i].idempotencyKey, filing]]
      )
    )
  }
  const rows = (
    game: PlannedGame,
    request: StoredRequest
  ): Insertable<SchedulePreviewGamesTable> => ({
    preview_id: previewId,
    game_key: game.key,
    division_id: game.divisionId,
    home_team_id: game.homeTeamId,
    away_team_id: game.awayTeamId,
    request_id: request.id,
    game_id: request.status === 'accepted' ? request.game_id : null
  })
  const requests: StoredRequest[] = []
  if (options.oneByOne === true)
    for (const [i, game] of proposing.entries()) {
      const request = await proposeGame(
        trx,
        actor,
        bodies[i],
        clock,
        undefined,
        context
      )
      await trx
        .insertInto('schedule_preview_games')
        .values(rows(game, request))
        .execute()
      requests.push(request)
    }
  else {
    requests.push(...(await proposeGames(trx, actor, bodies, clock, context)))
    for (const run of runsOf(
      proposing.map((game, i) => rows(game, requests[i]))
    ))
      await trx.insertInto('schedule_preview_games').values(run).execute()
  }
  for (const [i, game] of proposing.entries())
    for (const [teamId, divisionId] of [
      [game.homeTeamId, game.divisionId],
      // A visitor's game is sent with its own division's.
      [game.awayTeamId, filings[i]?.crossDivisionId ?? game.divisionId]
    ])
      if (requests[i].status === 'accepted')
        tally(tallies, teamId, divisionId).scheduled++
      else tally(tallies, teamId, divisionId).awaiting++
}

/** A planned game's proposal, from its division, under its own key. */
function proposalOf(
  previewId: string,
  game: PlannedGame,
  timezone: string,
  crossover: Crossover | null
): GameProposal {
  return {
    sender: { kind: 'division', id: game.divisionId },
    game: {
      homeTeamId: game.homeTeamId,
      awayTeamId: game.awayTeamId,
      divisionId: game.divisionId,
      startAt: game.startAt,
      endAt: game.endAt,
      timezone,
      venue: null,
      outsideTournament: null,
      status: 'scheduled',
      exhibition: game.exhibition || crossover?.group.exhibition === true,
      fieldId: game.fieldId,
      fieldSize: game.size
    },
    idempotencyKey: `schedule:${previewId}:${game.key}`
  }
}
