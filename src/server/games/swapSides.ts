import { type Kysely, sql, type Transaction } from 'kysely'

import { conflict, notFound } from '../../common/errors'
import { storedGuests } from '../../common/guests'
import { recordOf } from '../../common/scoring/gumbo'
import { pregameRecord } from '../../common/scoring/sideSwap'
import { withoutNames } from '../../common/scoring/storedNames'
import { recordByTeam } from '../../common/scoring/teamRecord'
import { keyedBySide, listsByTeam, teamsOfRow } from '../../common/teamLists'
import { storedUnrostered } from '../../common/unroster'
import type { Database } from '../db/database'
import { changedLineupsDigest } from '../events/teamLineups'
import { recordIn } from '../events/wireRecords'
import { notifyGameChange, notifyPlaysChanged } from '../socket/gameChanges'
import { noteGameFigures } from '../socket/syncRevision'
import { gameHasPlays } from './fenceDistance'
import { requireNamedSides } from './namedSides'

export const SWAP_REFUSED =
  'Home and away can be swapped only before the first pitch'

/**
 * Whether a game may still swap home and away: neither under way nor final,
 * no play stored, and its open at-bat, if any, holds only lineup changes. A
 * game scored elsewhere has no plays here, but its status still says it
 * started. It allows exactly the games `swapEffect` answers `swap` for, but
 * a withdrawn one, which callers refuse first.
 */
export async function maySwapSides(
  trx: Kysely<Database>,
  game: { id: string; currentPlay: unknown; status: string }
): Promise<boolean> {
  return (
    game.status !== 'inProgress' &&
    game.status !== 'final' &&
    pregameRecord(game.currentPlay) &&
    !(await gameHasPlays(trx, game.id))
  )
}

/**
 * Swaps a game's home and away teams before its first pitch. Everything it
 * keeps about its teams is stored by team (its pregame lineups, its guests
 * and the players left off), so only the two team ids and the scores are
 * exchanged, with a crossover's two divisions, filed as it is in its home
 * team's; the Auto-Scheduler's row of a game it published follows, so the
 * game is listed and placed again as it now stands; the lineups digest
 * changes, so a device still holding the old
 * sides is refused as stale. Pregame lineups still stored by side, as an
 * older post or record left them, are first written by team, as the game
 * stood. The pregame is written in its stored form (`withoutNames`).
 *
 * Runs in the caller's transaction, which took `lockPlayerEdits` before any
 * `games` row lock, as every roster writer does; it may hold this game's
 * row already. Answers the lineups digest it gave the new sides.
 */
export async function swapGameSides(
  trx: Transaction<Database>,
  gameId: string
): Promise<string> {
  const found = await trx
    .selectFrom('games')
    .selectAll()
    .where('id', '=', gameId)
    .forUpdate()
    .executeTakeFirst()
  if (found == null) throw notFound()
  const game = requireNamedSides(found)
  if (!(await maySwapSides(trx, game))) throw conflict(SWAP_REFUSED)
  const before = teamsOfRow(game)
  const teams = {
    home_team_id: game.away_team_id,
    away_team_id: game.home_team_id,
    ...(game.cross_division_id != null && {
      division_id: game.cross_division_id,
      cross_division_id: game.division_id
    })
  }
  // The pregame lineups, wherever an older write left them: on the game's
  // at-bat in progress before records lived apart from it.
  const raw = game.pregame ?? recordIn(game.currentPlay)
  const record = raw == null ? null : recordOf({ teamStation: raw }, before)
  const digest = await changedLineupsDigest(
    trx,
    game,
    'sides',
    teams.home_team_id,
    teams.away_team_id,
    game.play_generation
  )
  await trx
    .updateTable('games')
    .set({
      ...teams,
      home_score: game.away_score,
      away_score: game.home_score,
      // Lists still keyed by side are written by team, so they follow it.
      ...(keyedBySide(game.guests, before)
        ? { guests: listsByTeam(storedGuests(game.guests, before), before) }
        : {}),
      ...(keyedBySide(game.unrostered, before)
        ? {
            unrostered: listsByTeam(
              storedUnrostered(game.unrostered, before),
              before
            )
          }
        : {}),
      ...(record == null
        ? {}
        : {
            currentPlay: null,
            // Read back through the cleaners, its players named '': it is
            // stored, as every record is, naming nobody.
            pregame: withoutNames(recordByTeam(record, before))
          }),
      lineups_digest: digest,
      updated_at: new Date()
    })
    .where('id', '=', gameId)
    .execute()
  await trx
    .updateTable('schedule_preview_games')
    .set({
      home_team_id: teams.home_team_id,
      away_team_id: teams.away_team_id,
      ...(game.cross_division_id != null && {
        division_id: game.cross_division_id
      })
    })
    .where('game_id', '=', gameId)
    .execute()
  // Withdrawn lines are kept by side, and go with their team.
  await trx
    .updateTable('game_withdrawn_players')
    .set({ side: sql`case when side = 'home' then 'away' else 'home' end` })
    .where('game_id', '=', gameId)
    .execute()
  // The teams' lists show the game on its new side, and every screen
  // holding it reads its sides, lineups and at-bat again. A crossover left
  // the division it was filed in.
  await noteGameFigures(
    trx,
    gameId,
    game.cross_division_id == null ? undefined : game
  )
  await notifyGameChange(trx, { game: gameId, kind: 'game' })
  if (record != null) {
    await notifyPlaysChanged(trx, gameId)
    await notifyGameChange(trx, { game: gameId, kind: 'lineups' })
  }
  return digest
}
