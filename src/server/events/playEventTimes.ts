import { asArray, asNumber, asObject, asUnknown } from 'cleaners'
import type { Kysely } from 'kysely'

import { badRequest, conflict, notFound } from '../../common/errors'
import type { Database } from '../db/database'
import { IMPORTS_MOVED } from './postPlays'

/**
 * The body of `PATCH /games/:gameId/events`: for plays a game already has,
 * by `atBatIndex`, every event on each with the time it was tapped. Only the
 * importer before import API v1 sent it, for the record-less plays it had
 * stored.
 */
export const asPlayEventsBody = asObject({
  plays: asArray(
    asObject({
      atBatIndex: asNumber,
      playEvents: asArray(asUnknown)
    })
  )
})
export type PlayEventsBody = ReturnType<typeof asPlayEventsBody>

/**
 * `PATCH /games/:gameId/events` writes nothing now. Events were only ever
 * put on plays an outside scorer stored without records, and an import now
 * sends its plays, with every action's time, through import API v1, which
 * replaces the game whole. A game TeamStation scores is refused as before
 * (409); every other answers `400 imports use /api/import/v1`.
 */
export async function addPlayEvents(
  db: Kysely<Database>,
  gameId: string
): Promise<never> {
  const game = await db
    .selectFrom('games')
    .select('scoringOwner')
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound()
  if (game.scoringOwner === 'teamstation')
    throw conflict('This game is scored in TeamStation')
  throw badRequest(IMPORTS_MOVED)
}
