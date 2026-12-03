import type { Kysely } from 'kysely'

import { type PresetId, PRESETS } from '../../common/gameRules/presets'
import {
  type ResolvedGameRules,
  resolveGameRules,
  type StoredAtLevel
} from '../../common/gameRules/resolve'
import { asStoredGameRules } from '../../common/gameRules/stored'
import type { Database } from '../db/database'

/**
 * The stored levels of a group's Game Rules, outermost first, for
 * `resolveGameRules`: a league, its seasons, their divisions, their teams.
 * A stored value is read leniently, so a bad one counts as nothing set.
 */

/** One level's stored rules; a null stores nothing. */
export const atLevel = (
  level: StoredAtLevel['level'],
  raw: unknown
): StoredAtLevel => ({
  level,
  stored: raw == null ? null : asStoredGameRules(raw)
})

/** A league's level, or none for a league that does not exist. */
async function leagueLevels(
  db: Kysely<Database>,
  leagueId: string | null | undefined
): Promise<StoredAtLevel[]> {
  if (leagueId == null) return []
  const league = await db
    .selectFrom('leagues')
    .select('game_rules')
    .where('id', '=', leagueId)
    .executeTakeFirst()
  return league == null ? [] : [atLevel('league', league.game_rules)]
}

/** A division's levels with its name and season, or null when it does not exist. */
export interface DivisionChain {
  levels: StoredAtLevel[]
  name: string
  seasonId: string | null
}

/**
 * A division's levels, outermost first: its league's and its season's when
 * it has them (a league-less division has neither), then its own.
 */
export async function divisionChain(
  db: Kysely<Database>,
  divisionId: string
): Promise<DivisionChain | null> {
  const division = await db
    .selectFrom('divisions')
    .leftJoin('leagues', 'leagues.id', 'divisions.league_id')
    .leftJoin('seasons', 'seasons.id', 'divisions.season_id')
    .select([
      'divisions.game_rules as division',
      'divisions.name',
      'divisions.league_id',
      'divisions.season_id',
      'leagues.game_rules as league',
      'seasons.game_rules as season'
    ])
    .where('divisions.id', '=', divisionId)
    .executeTakeFirst()
  if (division == null) return null
  return {
    levels: [
      ...(division.league_id == null
        ? []
        : [atLevel('league', division.league)]),
      ...(division.season_id == null
        ? []
        : [atLevel('season', division.season)]),
      atLevel('division', division.division)
    ],
    name: division.name,
    seasonId: division.season_id
  }
}

/** A division's levels (`divisionChain`), none for a division that does not exist. */
export async function divisionLevels(
  db: Kysely<Database>,
  divisionId: string
): Promise<StoredAtLevel[]> {
  return (await divisionChain(db, divisionId))?.levels ?? []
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

/**
 * A team's own levels: its division's and the team's, or for a team in no
 * division its league's (when it has one) and the team's. These are the
 * team's own rules, for its plan grid, positions and settings.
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
  const outer =
    division == null
      ? await leagueLevels(db, team.league_id)
      : await divisionLevels(db, division)
  return [...outer, atLevel('team', team.game_rules)]
}

/**
 * The class a division plays in: its preset's classification, or the
 * division's own name under a preset with none (Baseball).
 */
export const divisionClass = (
  presetId: PresetId,
  divisionName: string
): string => PRESETS[presetId].classification ?? divisionName

/** The groups that hold Game Rules, by kind and id. */
export type GameRulesGroup =
  | { kind: 'league'; id: string }
  | { kind: 'division'; id: string }
  | { kind: 'team'; id: string }

/** The rules a league, division or team resolves to, with each switch's source. */
export async function groupGameRules(
  db: Kysely<Database>,
  ref: GameRulesGroup
): Promise<ResolvedGameRules> {
  switch (ref.kind) {
    case 'league':
      return resolveGameRules(await leagueLevels(db, ref.id))
    case 'division':
      return resolveGameRules(await divisionLevels(db, ref.id))
    case 'team':
      return resolveGameRules(await teamLevels(db, ref.id))
  }
}

/** The rules a season resolves to: its league's, then its own. */
export async function seasonGameRules(
  db: Kysely<Database>,
  seasonId: string
): Promise<ResolvedGameRules> {
  const season = await db
    .selectFrom('seasons')
    .select(['game_rules', 'league_id'])
    .where('id', '=', seasonId)
    .executeTakeFirst()
  if (season == null) return resolveGameRules([])
  return resolveGameRules([
    ...(await leagueLevels(db, season.league_id)),
    atLevel('season', season.game_rules)
  ])
}
