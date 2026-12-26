import { createHash } from 'node:crypto'

import type { Transaction } from 'kysely'

import { badRequest, conflict } from '../../common/errors'
import { lockPlayerEdits } from '../admin/people'
import {
  matchedOrNewPlayer,
  newPlayerChoice,
  newPlayerName
} from '../assessments/newPlayer'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import type { Database } from '../db/database'
import { enrollInSeason } from './players'

/**
 * Puts a player entered by name in the season: the player, their birth date
 * in the league's private registration and their place in the season, in the
 * caller's transaction. Sent again with the same `operationId` it answers the
 * player it made. The caller has checked that the actor administers the
 * league, and holds the parent graph's lock.
 */
export async function addNewSeasonPlayer(
  trx: Transaction<Database>,
  actor: Actor,
  leagueId: string,
  seasonId: string,
  data: Record<string, unknown>
): Promise<{ userId: string; added: boolean }> {
  const { operationId } = data
  if (data.userId !== undefined)
    throw badRequest('Choose a player or enter a new one, not both')
  if (
    typeof operationId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(operationId)
  )
    throw badRequest('Supply a creation key for this new player.')
  const choice = newPlayerChoice(data)
  const name = newPlayerName(data.name)
  const key = JSON.stringify(['season-player', seasonId, operationId])
  const hash = createHash('sha256')
    .update(JSON.stringify([name, choice ?? null]))
    .digest('hex')
  // Two sends of one creation queue here, so the second finds its receipt.
  await lockPlayerEdits(trx)
  await lockKeys(trx, ['assessment-enrollment:' + leagueId])
  const held = await trx
    .selectFrom('creation_idempotency')
    .select(['body_hash', 'response'])
    .where('user_id', '=', actor.userId)
    .where('key', '=', key)
    .executeTakeFirst()
  if (held != null) {
    if (held.body_hash !== hash)
      throw conflict('This creation key belongs to another player.')
    return {
      userId: (held.response as { userId: string }).userId,
      added: false
    }
  }
  const userId = await matchedOrNewPlayer(
    trx,
    actor,
    leagueId,
    name,
    choice,
    seasonId
  )
  const added = await enrollInSeason(trx, seasonId, [userId])
  await trx
    .insertInto('creation_idempotency')
    .values({
      user_id: actor.userId,
      key,
      body_hash: hash,
      response: JSON.stringify({ userId })
    })
    .execute()
  return { userId, added: added.length > 0 }
}
