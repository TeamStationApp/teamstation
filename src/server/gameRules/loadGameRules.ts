import type { Kysely } from 'kysely'

import { notFound } from '../../common/errors'
import {
  type GameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import {
  resolveGameRules,
  type StoredAtLevel
} from '../../common/gameRules/resolve'
import {
  type BetweenDivisions,
  isHomeRunAnswer
} from '../../common/gameRules/stored'
import { isSoftball } from '../../common/gameRules/types'
import type { Database } from '../db/database'
import { teamDivisionForGame } from '../seasons/teamDivision'
import { divisionChain, teamLevels } from './chain'
import { type LockColumns, lockedRulesOf } from './lockedRules'

/** What a game resolves to today, and the division each side plays it for. */
export interface ResolvedGame {
  rules: GameRulesForGame
  divisions: { home: string | null; away: string | null }
}

interface Side {
  levels: StoredAtLevel[]
  divisionId: string | null
  leagueId: string | null
}

/**
 * One side of a game: the division the team plays it for, else the game's own
 * division when it has one (a guest team, a team not active in the game's
 * season), else none, and then the team's own levels. A crossover's visitor
 * plays under its own division (`cross_division_id`) whether or not the game
 * counts there; where a game counts is `crossFor`'s, not this.
 */
async function sideOf(
  db: Kysely<Database>,
  game: GameRow,
  teamId: string
): Promise<Side> {
  const gameDivisionId = game.division_id
  const divisionId =
    (game.cross_division_id != null && gameDivisionId != null
      ? teamId === game.away_team_id
        ? game.cross_division_id
        : gameDivisionId
      : await teamDivisionForGame(db, gameDivisionId, teamId)) ?? gameDivisionId
  const chain = divisionId == null ? null : await divisionChain(db, divisionId)
  return chain == null
    ? { levels: await teamLevels(db, teamId), divisionId: null, leagueId: null }
    : { levels: chain.levels, divisionId, leagueId: chain.leagueId }
}

/**
 * Whose limit applies between these two sides: their league's setting, when
 * they play for two of its divisions and the league's own set is a softball
 * one. Else null, and each team has its own.
 */
function betweenOf(home: Side, away: Side): BetweenDivisions | null {
  if (
    home.leagueId == null ||
    home.leagueId !== away.leagueId ||
    home.divisionId === away.divisionId
  )
    return null
  const league = home.levels.filter(({ level }) => level === 'league')
  if (!isSoftball(resolveGameRules(league).rules)) return null
  return league[0]?.stored?.betweenDivisions ?? 'own'
}

/** The columns of a game's row its resolution reads. */
const GAME_COLUMNS = [
  'home_team_id',
  'away_team_id',
  'division_id',
  'cross_division_id',
  'home_run_rule'
] as const

interface GameRow {
  home_team_id: string
  away_team_id: string
  division_id: string | null
  cross_division_id: string | null
  home_run_rule: string | null
}

/** A game's two sides, each through the division its team plays it for. */
const sidesOf = async (
  db: Kysely<Database>,
  game: GameRow
): Promise<{ home: Side; away: Side }> => ({
  home: await sideOf(db, game, game.home_team_id),
  away: await sideOf(db, game, game.away_team_id)
})

/** What a game between these two sides resolves to, under its stored answer. */
const rulesBetween = (
  home: Side,
  away: Side,
  { home_run_rule: answer }: GameRow
): GameRulesForGame =>
  rulesForGame({
    homeRules: resolveGameRules(home.levels).rules,
    awayRules: resolveGameRules(away.levels).rules,
    between: betweenOf(home, away),
    answer: isHomeRunAnswer(answer) ? answer : null
  })

/** What the game with this row resolves to, by the levels of its two sides. */
async function resolveRow(
  db: Kysely<Database>,
  game: GameRow
): Promise<ResolvedGame> {
  const { home, away } = await sidesOf(db, game)
  return {
    rules: rulesBetween(home, away, game),
    divisions: { home: home.divisionId, away: away.divisionId }
  }
}

/** What a game resolves to today, whether or not it is locked (`resolveRow`). */
export async function resolvedGame(
  db: Kysely<Database>,
  gameId: string
): Promise<ResolvedGame> {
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
    : { locked: false, rules: (await resolveRow(db, game)).rules }
}

/**
 * The rules a game folds with, and, for a reader who `scores` it, those it
 * would take with home and away swapped, for a phone that swaps them with no
 * connection: each team keeps its division, so its side's levels are the same
 * either way round. A locked game's are what it would take after the reset
 * such a swap needs. Left out where neither order is a softball game. `game`
 * is the row the caller read, and `db` no transaction: the sides are read at
 * once.
 */
export async function gameRulesBothWays(
  db: Kysely<Database>,
  game: GameRow & LockColumns & { id: string },
  scores: boolean
): Promise<{ rules: GameRulesForGame; swappedRules?: GameRulesForGame }> {
  const locked = lockedRulesOf(game.id, game)
  if (!scores && locked != null) return { rules: locked }
  const [home, away] = await Promise.all([
    sideOf(db, game, game.home_team_id),
    sideOf(db, game, game.away_team_id)
  ])
  const rules = locked ?? rulesBetween(home, away, game)
  if (!scores) return { rules }
  const swappedRules = rulesBetween(away, home, game)
  return isSoftball(rules.rules) || isSoftball(swappedRules.rules)
    ? { rules, swappedRules }
    : { rules }
}

/** The rules a game folds with (`gameRulesState`). */
export async function loadGameRules(
  db: Kysely<Database>,
  gameId: string
): Promise<GameRulesForGame> {
  return (await gameRulesState(db, gameId)).rules
}
