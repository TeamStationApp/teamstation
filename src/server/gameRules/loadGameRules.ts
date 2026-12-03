import type { Kysely } from 'kysely'

import { notFound } from '../../common/errors'
import {
  asGameRulesForGame,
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
 * One side of a game: the division the team plays it for, else the game's
 * own division when it has one (a guest team, a team not active in the
 * game's season), else none, and then the team's own levels.
 */
async function sideOf(
  db: Kysely<Database>,
  gameDivisionId: string | null,
  teamId: string
): Promise<Side> {
  const divisionId =
    (await teamDivisionForGame(db, gameDivisionId, teamId)) ?? gameDivisionId
  const chain = divisionId == null ? null : await divisionChain(db, divisionId)
  if (divisionId == null || chain == null) {
    return { levels: await teamLevels(db, teamId), division: null }
  }
  const team = await db
    .selectFrom('teams')
    .select('game_rules')
    .where('id', '=', teamId)
    .executeTakeFirst()
  return {
    levels: [...chain.levels, atLevel('team', team?.game_rules ?? null)],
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

/**
 * The rules a game resolves to today, whether or not it is locked: each
 * side's chain (game → team → that team's division for the game → season →
 * league), the season's pair when both sides' divisions are in one season,
 * and the game's stored choices.
 */
export async function resolvedRulesForGame(
  db: Kysely<Database>,
  gameId: string
): Promise<GameRulesForGame> {
  const game = await db
    .selectFrom('games')
    .select(['home_team_id', 'away_team_id', 'division_id', 'game_rules'])
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound('Game not found')
  const home = await sideOf(db, game.division_id, game.home_team_id)
  const away = await sideOf(db, game.division_id, game.away_team_id)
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
 * The rules a game folds with: the locked ones once it has stored anything
 * scored, else what it resolves to today. A locked value that does not
 * clean counts as unlocked.
 */
export async function loadGameRules(
  db: Kysely<Database>,
  gameId: string
): Promise<GameRulesForGame> {
  const game = await db
    .selectFrom('games')
    .select('locked_rules')
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound('Game not found')
  return (
    asGameRulesForGame(game.locked_rules) ??
    (await resolvedRulesForGame(db, gameId))
  )
}
