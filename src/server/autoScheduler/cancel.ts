import type { Kysely } from 'kysely'

import { namedTeamIds } from '../../common/openSides'
import type { Database } from '../db/database'
import type { Clock } from '../groups/requests'
import { notifyGameChanges } from '../socket/gameChanges'
import { noteScopeChange } from '../socket/syncRevision'
import { refreshFieldWarnings } from '../venues/fieldWarnings'

/** What a publication did to one team's games. */
export interface TeamTally {
  scheduled: number
  awaiting: number
  removed: number
  /** The seasons the team's changed games are in. */
  seasonIds: Set<string>
}

export type Tallies = Map<string, TeamTally>

export function tally(
  tallies: Tallies,
  teamId: string,
  seasonId: string | null
): TeamTally {
  let found = tallies.get(teamId)
  if (found == null) {
    found = { scheduled: 0, awaiting: 0, removed: 0, seasonIds: new Set() }
    tallies.set(teamId, found)
  }
  if (seasonId != null) found.seasonIds.add(seasonId)
  return found
}

/**
 * Removes scheduled games for a rebuild or an administrator's clearing.
 * Preserves the cancellation reason, supersedes pending changes, refreshes
 * field warnings and tells open game screens. Counts each removal for both
 * teams.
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
    .returning(['id', 'field_id', 'home_team_id', 'away_team_id', 'season_id'])
    .execute()
  if (cancelled.length === 0) return []
  const ids = cancelled.map(game => game.id)
  // A clearing supersedes only the request IDs bound to its confirmation.
  if (reason !== 'cleared')
    await trx
      .updateTable('group_requests')
      .set({
        status: 'superseded',
        resolved_at: clock.now(),
        resolved_by: actorId
      })
      .where('kind', 'in', ['game', 'gameChange'])
      .where('game_id', 'in', ids)
      .where('status', '=', 'pending')
      .execute()
  for (const game of cancelled) {
    const teams = namedTeamIds(game.home_team_id, game.away_team_id)
    for (const teamId of teams) tally(tallies, teamId, game.season_id).removed++
    // Cancelled, it leaves its teams' records and its season's schedule:
    // `noteGameFigures`, of the row as the update left it.
    noteScopeChange(trx, { gameId: game.id })
    for (const teamId of teams) noteScopeChange(trx, { teamId })
    if (game.season_id != null)
      noteScopeChange(trx, { seasonId: game.season_id })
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
