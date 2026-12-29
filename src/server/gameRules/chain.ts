import type { Kysely } from 'kysely'

import type { StoredAtLevel } from '../../common/gameRules/resolve'
import { asStoredGameRules } from '../../common/gameRules/stored'
import type { RuleLevel } from '../../common/gameRules/types'
import type { Database } from '../db/database'

/**
 * The stored levels of a group's Game Rules, outermost first, for
 * `resolveGameRules`: a league, then a division; or a team that is in no
 * league and no division. A stored value is read leniently, so a bad one
 * counts as nothing set.
 */

/** One level's stored rules; a null stores nothing. */
const atLevel = (level: RuleLevel, raw: unknown): StoredAtLevel => ({
  level,
  stored: raw == null ? null : asStoredGameRules(raw)
})

/** A league's level, or none for a league that does not exist. */
async function leagueLevels(
  db: Kysely<Database>,
  leagueId: string
): Promise<StoredAtLevel[]> {
  const league = await db
    .selectFrom('leagues')
    .select('game_rules')
    .where('id', '=', leagueId)
    .executeTakeFirst()
  return league == null ? [] : [atLevel('league', league.game_rules)]
}

/** A division's levels and its league, or null when it does not exist. */
export interface DivisionChain {
  levels: StoredAtLevel[]
  leagueId: string | null
}

/**
 * A division's levels, outermost first: its league's when it has one, then
 * its own.
 */
export async function divisionChain(
  db: Kysely<Database>,
  divisionId: string
): Promise<DivisionChain | null> {
  const division = await db
    .selectFrom('divisions')
    .leftJoin('leagues', 'leagues.id', 'divisions.league_id')
    .select([
      'divisions.game_rules as division',
      'divisions.league_id',
      'leagues.game_rules as league'
    ])
    .where('divisions.id', '=', divisionId)
    .executeTakeFirst()
  if (division == null) return null
  return {
    levels: [
      ...(division.league_id == null
        ? []
        : [atLevel('league', division.league)]),
      atLevel('division', division.division)
    ],
    leagueId: division.league_id
  }
}

/**
 * The team's own division: of its active divisions, the one that starts
 * latest (then the lowest id), or null for a team in none.
 */
export async function teamDivision(
  db: Kysely<Database>,
  teamId: string
): Promise<string | null> {
  const row = await db
    .selectFrom('division_teams')
    .innerJoin('divisions', 'divisions.id', 'division_teams.division_id')
    .select('divisions.id')
    .where('division_teams.team_id', '=', teamId)
    .where('division_teams.active', '=', true)
    .orderBy('divisions.starts_on', 'desc')
    .orderBy('divisions.id')
    .executeTakeFirst()
  return row?.id ?? null
}

/** Whether a team is in a league or a division, whose rules are then its own. */
export async function teamHasParent(
  db: Kysely<Database>,
  teamId: string
): Promise<boolean> {
  const team = await db
    .selectFrom('teams')
    .select('league_id')
    .where('id', '=', teamId)
    .executeTakeFirst()
  return team?.league_id != null || (await teamDivision(db, teamId)) != null
}

/**
 * The levels a team plays under by itself: its division's, else its
 * league's, else its own. What a team stored is read only while it is in
 * neither, and applies again if it leaves both.
 */
export async function teamLevels(
  db: Kysely<Database>,
  teamId: string
): Promise<StoredAtLevel[]> {
  const team = await db
    .selectFrom('teams')
    .select(['game_rules', 'league_id'])
    .where('id', '=', teamId)
    .executeTakeFirst()
  if (team == null) return []
  const division = await teamDivision(db, teamId)
  if (division != null) return (await divisionChain(db, division))?.levels ?? []
  return team.league_id != null
    ? await leagueLevels(db, team.league_id)
    : [atLevel('team', team.game_rules)]
}

/** The groups that hold Game Rules, by kind and id. */
export interface GameRulesGroup {
  kind: RuleLevel
  id: string
}

/** A league's, division's or team's levels, outermost first. */
export async function groupLevels(
  db: Kysely<Database>,
  ref: GameRulesGroup
): Promise<StoredAtLevel[]> {
  switch (ref.kind) {
    case 'league':
      return await leagueLevels(db, ref.id)
    case 'division':
      return (await divisionChain(db, ref.id))?.levels ?? []
    case 'team':
      return await teamLevels(db, ref.id)
  }
}
