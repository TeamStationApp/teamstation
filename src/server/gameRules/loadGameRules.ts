import type { Kysely } from 'kysely'

import { notFound } from '../../common/errors'
import {
  type GameDivision,
  type GameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import { asDivisionPairs, pairFor } from '../../common/gameRules/pairs'
import type { PresetId } from '../../common/gameRules/presets'
import {
  resolveGameRules,
  type StoredAtLevel
} from '../../common/gameRules/resolve'
import { asStoredGameRules } from '../../common/gameRules/stored'
import type { Database } from '../db/database'
import { teamDivisionForGame } from '../seasons/teamDivision'
import { atLevel, divisionChain, divisionClass, teamLevels } from './chain'
import { lockedRulesOf } from './lockedRules'

interface Side {
  levels: StoredAtLevel[]
  division: {
    id: string
    name: string
    seasonId: string | null
    /** What the division's own chain resolves to, for its class. */
    presetId: PresetId
  } | null
}

/**
 * One side of a game: the division the team plays it for, else the game's own
 * division when it has one (a guest team, a team not active in the game's
 * season), else none, and then the team's own levels. A crossover's visitor
 * plays under its own division (`cross_division_id`) whether or not the game
 * counts there; where a game counts is `crossFor`'s, not this. `teamRules` is
 * the team's stored rules, read with the other side's.
 */
async function sideOf(
  db: Kysely<Database>,
  game: GameRow,
  teamId: string,
  teamRules: unknown
): Promise<Side> {
  const gameDivisionId = game.division_id
  const divisionId =
    (game.cross_division_id != null && gameDivisionId != null
      ? teamId === game.away_team_id
        ? game.cross_division_id
        : gameDivisionId
      : await teamDivisionForGame(db, gameDivisionId, teamId)) ?? gameDivisionId
  const chain = divisionId == null ? null : await divisionChain(db, divisionId)
  if (divisionId == null || chain == null) {
    return { levels: await teamLevels(db, teamId), division: null }
  }
  return {
    levels: [...chain.levels, atLevel('team', teamRules)],
    division: {
      id: divisionId,
      name: chain.name,
      seasonId: chain.seasonId,
      presetId: resolveGameRules(chain.levels).presetId
    }
  }
}

const gameDivision = (side: Side): GameDivision | null =>
  side.division == null
    ? null
    : {
        id: side.division.id,
        class: divisionClass(side.division.presetId, side.division.name)
      }

/** The columns of a game's row its resolution reads. */
const GAME_COLUMNS = [
  'home_team_id',
  'away_team_id',
  'division_id',
  'cross_division_id',
  'game_rules'
] as const

interface GameRow {
  home_team_id: string
  away_team_id: string
  division_id: string | null
  cross_division_id: string | null
  game_rules: unknown
}

/**
 * What the game with this row resolves to: each side's chain (game → team →
 * that team's division for the game → season → league), the season's pair
 * when both sides' divisions are in one season, and the game's stored
 * choices.
 */
async function resolveRow(
  db: Kysely<Database>,
  game: GameRow
): Promise<GameRulesForGame> {
  const teams = await db
    .selectFrom('teams')
    .select(['id', 'game_rules'])
    .where('id', 'in', [game.home_team_id, game.away_team_id])
    .execute()
  const rulesOf = (teamId: string): unknown =>
    teams.find(team => team.id === teamId)?.game_rules ?? null
  const home = await sideOf(
    db,
    game,
    game.home_team_id,
    rulesOf(game.home_team_id)
  )
  const away = await sideOf(
    db,
    game,
    game.away_team_id,
    rulesOf(game.away_team_id)
  )
  const gameLevel = atLevel('game', game.game_rules)
  const seasonId = home.division?.seasonId
  const sameSeason = seasonId != null && away.division?.seasonId === seasonId
  const season = sameSeason
    ? await db
        .selectFrom('seasons')
        .select('division_pairs')
        .where('id', '=', seasonId)
        .executeTakeFirst()
    : undefined
  const pair =
    season == null
      ? null
      : pairFor(
          asDivisionPairs(season.division_pairs),
          home.division?.id,
          away.division?.id
        )
  return rulesForGame({
    homeRules: resolveGameRules([...home.levels, gameLevel]),
    awayRules: resolveGameRules([...away.levels, gameLevel]),
    pair,
    choices: asStoredGameRules(game.game_rules).choices ?? {},
    divisions: { home: gameDivision(home), away: gameDivision(away) }
  })
}

/**
 * The rules a game resolves to today, whether or not it is locked
 * (`resolveRow`).
 */
export async function resolvedRulesForGame(
  db: Kysely<Database>,
  gameId: string
): Promise<GameRulesForGame> {
  const game = await db
    .selectFrom('games')
    .select(GAME_COLUMNS)
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound('Game not found')
  return await resolveRow(db, game)
}

/**
 * The rules a game folds with, and whether they are locked, from one read
 * of its row: the locked ones once it has stored anything scored, read so
 * that a lock never stops being one (`lockedRulesOf`), else what it
 * resolves to today.
 */
export async function gameRulesState(
  db: Kysely<Database>,
  gameId: string
): Promise<{ locked: boolean; rules: GameRulesForGame }> {
  const game = await db
    .selectFrom('games')
    .select([...GAME_COLUMNS, 'locked_rules', 'locked_at'])
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound('Game not found')
  const locked = lockedRulesOf(gameId, game)
  return locked != null
    ? { locked: true, rules: locked }
    : { locked: false, rules: await resolveRow(db, game) }
}

/** The rules a game folds with (`gameRulesState`). */
export async function loadGameRules(
  db: Kysely<Database>,
  gameId: string
): Promise<GameRulesForGame> {
  return (await gameRulesState(db, gameId)).rules
}
