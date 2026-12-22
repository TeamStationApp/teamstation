import { type Kysely, type RawBuilder, sql } from 'kysely'

import { conflict } from '../../common/errors'
import { bothSidesNamed, OPEN_SIDE_NAME } from '../../common/openSides'
import type { Database } from '../db/database'

/** A game row's sides; a null side is open, its team not known yet. */
export interface GameSideIds {
  home_team_id: string | null
  away_team_id: string | null
}

/** A game row whose sides both name a team. */
export type NamedSides<T extends GameSideIds> = T & {
  home_team_id: string
  away_team_id: string
}

/** The refusal of a scoring write that meets a side whose team is not known. */
export const OPEN_SIDE_UNSCORED =
  "This game's team is TBD. Choose its team before scoring it."

/**
 * Whether both of a game's sides name a team: the app's `hasNamedSides`
 * (`common/openSides.ts`) for a row's snake_case ids, by the one rule.
 */
export function hasNamedSides<T extends GameSideIds>(
  game: T
): game is NamedSides<T> {
  return bothSidesNamed(game.home_team_id, game.away_team_id)
}

/**
 * The game, once both its sides name a team. Scoring, its lineups, guests
 * and swaps run only on such a game: one with an open side is refused
 * (409) rather than scored against a team it does not have.
 */
export function requireNamedSides<T extends GameSideIds>(
  game: T
): NamedSides<T> {
  if (!hasNamedSides(game)) throw conflict(OPEN_SIDE_UNSCORED)
  return game
}

/**
 * Whether a `teams` row, read under the name `teams`, is the placeholder a
 * first scoring write gave an open side (`openSides.ts`), whatever it is
 * named since. The division it is under is its parent for the division's roles
 * alone, so a reader that takes a division's teams from `division_team_parents`
 * leaves it out.
 */
export const isOpenSideTeam = (teams = 'teams'): RawBuilder<boolean> =>
  sql<boolean>`(${sql.ref(`${teams}.kind`)} = 'external' and ${sql.ref(`${teams}.created_from`)} = 'openSide')`

/**
 * Whether that row is a TBD placeholder: still named TBD, so it stands for
 * nobody but its one game's opponent. A reader that finds teams another way
 * (a game's sides, a name, a role) leaves these out. Renamed, it is found as
 * any other placeholder is.
 */
export const isTbdPlaceholder = (teams = 'teams'): RawBuilder<boolean> =>
  sql<boolean>`(${isOpenSideTeam(teams)} and ${sql.ref(`${teams}.name`)} = ${OPEN_SIDE_NAME})`

/**
 * Whether a first scoring write gave this game a side (`fillOpenSides`),
 * whichever write it was and whatever the side's team is named since: its
 * teams are settled, though a guest added or a player left off stores no play
 * and no lineup. A renamed one may play later games too, which it settles
 * nothing of: there the team is older than the game.
 */
export async function sideWasFilled(
  db: Kysely<Database>,
  gameId: string
): Promise<boolean> {
  const row = await db
    .selectFrom('games')
    .innerJoin('teams', join =>
      join.on(eb =>
        eb.or([
          eb('teams.id', '=', eb.ref('games.home_team_id')),
          eb('teams.id', '=', eb.ref('games.away_team_id'))
        ])
      )
    )
    .select('teams.id')
    .where('games.id', '=', gameId)
    .where('teams.created_from', '=', 'openSide')
    .whereRef('teams.created_at', '>=', 'games.created_at')
    .executeTakeFirst()
  return row != null
}
