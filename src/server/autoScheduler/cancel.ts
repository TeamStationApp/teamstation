import type { Kysely } from 'kysely'

import { namedTeamIds } from '../../common/openSides'
import type { Database } from '../db/database'
import { settlePlaceholders } from '../games/openSides'
import type { Clock } from '../groups/requests'
import { requestedSides } from '../schedule/supersedeGameRequests'
import { notifyGameChanges } from '../socket/gameChanges'
import { noteScopeChange } from '../socket/syncRevision'
import { refreshFieldWarnings } from '../venues/fieldWarnings'

/** What a publication did to one team's games. */
export interface TeamTally {
  scheduled: number
  awaiting: number
  removed: number
  /** The divisions the team's changed games are in. */
  divisionIds: Set<string>
}

export type Tallies = Map<string, TeamTally>

export function tally(
  tallies: Tallies,
  teamId: string,
  divisionId: string | null
): TeamTally {
  let found = tallies.get(teamId)
  if (found == null) {
    found = { scheduled: 0, awaiting: 0, removed: 0, divisionIds: new Set() }
    tallies.set(teamId, found)
  }
  if (divisionId != null) found.divisionIds.add(divisionId)
  return found
}

/** Every division the tallied games are in. */
export function changedDivisions(tallies: Tallies): string[] {
  return [...tallies.values()].flatMap(({ divisionIds }) => [...divisionIds])
}

/**
 * Removes scheduled games for a rebuild or an administrator's clearing.
 * Preserves the cancellation reason, supersedes pending changes, refreshes
 * field warnings and tells open game screens. Counts each removal for both
 * teams, a crossover's visitors under their own division.
 */
export async function cancelAsRescheduled(
  trx: Kysely<Database>,
  gameIds: string[],
  clock: Clock,
  actorId: string,
  tallies: Tallies,
  reason: 'rescheduled' | 'cleared' = 'rescheduled'
): Promise<string[]> {
  if (gameIds.length === 0) return []
  const cancelled = await trx
    .updateTable('games')
    .set({
      status: 'cancelled',
      cancellation_reason: reason,
      updated_at: clock.now()
    })
    .where('id', 'in', gameIds)
    .where('status', '=', 'scheduled')
    .returning([
      'id',
      'field_id',
      'home_team_id',
      'away_team_id',
      'division_id',
      'cross_division_id',
      'counts_in_both'
    ])
    .execute()
  if (cancelled.length === 0) return []
  const ids = cancelled.map(game => game.id)
  // A clearing supersedes only the request IDs bound to its confirmation,
  // and settles what those held itself.
  const closed =
    reason === 'cleared'
      ? []
      : await trx
          .updateTable('group_requests')
          .set({
            status: 'superseded',
            resolved_at: clock.now(),
            resolved_by: actorId
          })
          .where('kind', 'in', ['game', 'gameChange'])
          .where('game_id', 'in', ids)
          .where('status', '=', 'pending')
          .returning(['kind', 'terms'])
          .execute()
  await settlePlaceholders(
    trx,
    [
      ...cancelled.flatMap(game => [game.home_team_id, game.away_team_id]),
      ...requestedSides(closed)
    ],
    clock
  )
  for (const game of cancelled) {
    const teams = namedTeamIds(game.home_team_id, game.away_team_id)
    for (const teamId of teams)
      tally(
        tallies,
        teamId,
        (teamId === game.away_team_id ? game.cross_division_id : null) ??
          game.division_id
      ).removed++
    // Cancelled, it leaves its teams' records and its division's schedule:
    // `noteGameFigures`, of the row as the update left it.
    noteScopeChange(trx, { gameId: game.id })
    for (const teamId of teams) noteScopeChange(trx, { teamId })
    if (game.division_id != null)
      noteScopeChange(trx, { divisionId: game.division_id, ofGames: true })
    if (game.cross_division_id != null && game.counts_in_both)
      noteScopeChange(trx, {
        divisionId: game.cross_division_id,
        ofGames: true
      })
  }
  await notifyGameChanges(
    trx,
    cancelled.map(game => ({ game: game.id, kind: 'game' as const }))
  )
  await refreshFieldWarnings(
    trx,
    cancelled.map(game => game.field_id),
    clock,
    ids,
    'ignore'
  )
  return ids
}
