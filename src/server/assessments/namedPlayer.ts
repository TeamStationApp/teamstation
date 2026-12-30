import { createHash } from 'node:crypto'

import type { Transaction } from 'kysely'

import { conflict } from '../../common/errors'
import type { NamedPlayer, NamedPlayerChoice } from '../../common/namedPlayer'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { inSeason } from '../seasons/players'
import { createPlayerIdentity } from '../teams/addPlayers'
import { expectedVersion } from './access'
import { registrationMatches } from './candidates'
import { savePlayerRegistration } from './playerRegistrations'

/**
 * A player added to a league by name, in draft setup or in a season. The
 * league's players of that name are answered first (409, `details.matches`);
 * then the one chosen is used, or a new player is made, and the birth date
 * sent is saved as the league's private registration.
 */

/**
 * The account of the player so named. Refusals carry the matches as they are
 * now; with `seasonId` each says whether it is in that season (`enrolled`).
 * The caller holds `lockPlayerEdits` and the league's enrollment lock.
 */
export async function namedPlayer(
  trx: Transaction<Database>,
  actor: Actor,
  leagueId: string,
  name: NamedPlayer,
  choice: NamedPlayerChoice,
  seasonId?: string
): Promise<string> {
  const { matchUserId, createDistinct, registrationVersion } = choice
  const found = await registrationMatches(trx, actor, leagueId, name)
  const refusal = async (): Promise<{ matches: unknown[] }> => {
    if (seasonId == null) return { matches: found }
    const enrolled = await inSeason(
      trx,
      seasonId,
      found.map(match => match.userId)
    )
    return {
      matches: found.map(match => ({
        ...match,
        enrolled: enrolled.has(match.userId)
      }))
    }
  }
  let userId: string
  if (matchUserId !== undefined) {
    const selected = found.find(match => match.userId === matchUserId)
    if (selected == null)
      throw conflict('Review the current matching players.', await refusal())
    if (
      (name.birthDate !== undefined || registrationVersion !== undefined) &&
      registrationVersion !== selected.registrationVersion
    )
      expectedVersion(
        registrationVersion,
        selected.registrationVersion,
        await refusal()
      )
    userId = selected.userId
  } else {
    if (found.length > 0 && createDistinct !== true)
      throw conflict(
        'Choose a matching player or create a distinct player.',
        await refusal()
      )
    userId = await createPlayerIdentity(trx, name, leagueId)
  }
  if (name.birthDate !== undefined)
    await savePlayerRegistration(trx, leagueId, userId, name.birthDate)
  return userId
}

/** What a create was asked for, kept under its operation id for a retry. */
export interface CreationReceipt {
  key: string
  hash: string
}

export function creationReceipt(
  key: readonly string[],
  body: unknown
): CreationReceipt {
  return {
    key: JSON.stringify(key),
    hash: createHash('sha256').update(JSON.stringify(body)).digest('hex')
  }
}

/** The player an earlier try made or chose; 409 when it asked for another. */
export async function heldCreation(
  trx: Transaction<Database>,
  actor: Actor,
  receipt: CreationReceipt
): Promise<string | undefined> {
  const held = await trx
    .selectFrom('creation_idempotency')
    .select(['body_hash', 'response'])
    .where('user_id', '=', actor.userId)
    .where('key', '=', receipt.key)
    .executeTakeFirst()
  if (held == null) return undefined
  if (held.body_hash !== receipt.hash)
    throw conflict('This creation key belongs to another player name.')
  return (held.response as { userId: string }).userId
}

export async function keepCreation(
  trx: Transaction<Database>,
  actor: Actor,
  receipt: CreationReceipt,
  userId: string
): Promise<void> {
  await trx
    .insertInto('creation_idempotency')
    .values({
      user_id: actor.userId,
      key: receipt.key,
      body_hash: receipt.hash,
      response: JSON.stringify({ userId })
    })
    .execute()
}
