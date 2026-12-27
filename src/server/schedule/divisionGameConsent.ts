import type { Kysely } from 'kysely'

import type { GameIntent } from '../../common/gameApprovals'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { readOnce } from '../db/readOnce'
import { canAdminister } from '../groups/rights'

/** The division's active teams, read once for all its games. */
async function activeTeams(
  db: Kysely<Database>,
  divisionId: string
): Promise<Set<string>> {
  return await readOnce(
    db,
    `division_teams:${divisionId}:active`,
    async () =>
      new Set(
        (
          await db
            .selectFrom('division_teams')
            .select('team_id')
            .where('division_id', '=', divisionId)
            .where('active', '=', true)
            .execute()
        ).map(row => row.team_id)
      )
  )
}

/**
 * Participation delegates game consent only inside its division, against
 * another member. A crossover has a member of each of its two divisions, so
 * it takes an administrator of both. An open side needs no consent: the named
 * sides must each be an active team of the division.
 */
export async function divisionGameConsent(
  db: Kysely<Database>,
  actor: Actor,
  game: Pick<GameIntent, 'divisionId' | 'homeTeamId' | 'awayTeamId'> & {
    crossDivisionId?: string | null
  }
): Promise<boolean> {
  const { homeTeamId, awayTeamId } = game
  if (
    game.divisionId == null ||
    (homeTeamId != null && homeTeamId === awayTeamId)
  )
    return false
  const asked = [
    game.divisionId,
    ...(game.crossDivisionId == null ? [] : [game.crossDivisionId])
  ]
  for (const id of asked)
    if (!(await canAdminister(db, actor, { kind: 'division', id })))
      return false
  const members = await activeTeams(db, game.divisionId)
  const visitors =
    game.crossDivisionId == null
      ? members
      : await activeTeams(db, game.crossDivisionId)
  const plays = (teams: Set<string>, teamId: string | null): boolean =>
    teamId == null || teams.has(teamId)
  // Either way round, as a change that swaps the sides has them.
  return (
    (plays(members, homeTeamId) && plays(visitors, awayTeamId)) ||
    (plays(members, awayTeamId) && plays(visitors, homeTeamId))
  )
}
