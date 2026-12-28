import { randomInt } from 'node:crypto'

import type { Kysely, Transaction } from 'kysely'

import { conflict, forbidden, HttpError, notFound } from '../../common/errors'
import { endsAt } from '../../common/nextGame'
import { gameInviteUrl } from '../../common/shareLinks'
import { BASE58_ALPHABET } from '../../common/userId'
import { onePerson } from '../admin/people'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import {
  findInviteByCode,
  inviteProblem,
  type RedeemedGroup,
  redeemGroupInvite
} from '../invites/invites'
import { clearIncorrect, countIncorrect, lockAttempts } from './codeAttempts'
import { grantGame } from './gameAccess'
import { mayShareGame } from './mayShare'

/**
 * Invites to one game: `/i/` and six characters anybody signed in may use
 * until they expire, which let them into that game alone, for good.
 *
 * Six characters can be guessed at, so a code is checked only for somebody
 * signed in, an unknown one and an expired one get the same answer, and an
 * account that keeps sending incorrect ones waits longer each time
 * (`codeAttempts.ts`).
 */

/** How long after its scheduled ending a game's invites work. */
const OPEN_AFTER_MS = 72 * 60 * 60 * 1000
const CODE_LENGTH = 6

/** The game's invite as the person who made it is answered. */
export interface MadeGameInvite {
  code: string
  url: string
  expiresAt: string
}

/** What a six-character code let somebody into. */
export type RedeemedCode =
  | RedeemedGroup
  | {
      /** False when they were let into the game before. */
      granted: boolean
      scope: { kind: 'game'; id: string; name: string }
    }

/** When a code made for this game now expires, or null with no start time. */
export function gameInviteDeadline(game: {
  startAt: Date | null
  endAt: Date | null
}): Date | null {
  if (game.startAt == null) return null
  const ends = endsAt({
    startAt: game.startAt.toISOString(),
    endAt: game.endAt?.toISOString()
  })
  return new Date(ends + OPEN_AFTER_MS)
}

function makeCode(): string {
  let code = ''
  for (let at = 0; at < CODE_LENGTH; at++)
    code += BASE58_ALPHABET[randomInt(BASE58_ALPHABET.length)]
  return code
}

/**
 * Makes an invite to this game, for whoever may share it. Its deadline is
 * worked out here and stored, so moving the game later does not move it.
 *
 * A code that is taken is drawn again: one a game has had, and one that is a
 * group's in any case, since a group's codes are read without regard to it.
 */
export async function makeGameInvite(
  db: Kysely<Database>,
  publicUrl: string,
  actor: Actor,
  gameId: string,
  now = new Date()
): Promise<MadeGameInvite> {
  const game = await db
    .selectFrom('games')
    .select([
      'home_team_id as homeTeamId',
      'away_team_id as awayTeamId',
      'start_at as startAt',
      'end_at as endAt'
    ])
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound()
  if (!(await mayShareGame(db, actor, game)))
    throw forbidden(
      'Only the players, guardians and staff of these teams may share this game'
    )
  const expiresAt = gameInviteDeadline(game)
  if (expiresAt == null)
    throw conflict('Set a start time before sharing this game')
  if (expiresAt <= now)
    throw conflict('This game ended too long ago to invite anybody to it')

  for (;;) {
    const code = makeCode()
    if ((await findInviteByCode(db, code)) != null) continue
    const made = await db
      .insertInto('game_invites')
      .values({
        code,
        game_id: gameId,
        created_by: actor.userId,
        expires_at: expiresAt
      })
      .onConflict(taken => taken.column('code').doNothing())
      .returning('code')
      .executeTakeFirst()
    if (made != null)
      return {
        code,
        url: gameInviteUrl(publicUrl, code),
        expiresAt: expiresAt.toISOString()
      }
  }
}

/** The game a code is for, live or expired, or undefined for no such code. */
async function gameOfCode(
  trx: Transaction<Database>,
  code: string
): Promise<{ id: string; name: string; expiresAt: Date } | undefined> {
  const row = await trx
    .selectFrom('game_invites')
    .innerJoin('games', 'games.id', 'game_invites.game_id')
    .innerJoin('teams as away', 'away.id', 'games.away_team_id')
    .innerJoin('teams as home', 'home.id', 'games.home_team_id')
    .select([
      'games.id as id',
      'game_invites.expires_at as expiresAt',
      'away.name as away',
      'home.name as home'
    ])
    .where('game_invites.code', '=', code)
    .executeTakeFirst()
  if (row == null) return undefined
  const { id, expiresAt, away, home } = row
  return { id, expiresAt, name: `${away} at ${home}` }
}

/**
 * The group invite this code is, taken up for this person, or undefined when
 * it is none that still works. Their first use of it clears their count.
 */
async function redeemGroupCode(
  trx: Transaction<Database>,
  actor: Actor,
  person: { userId: string; userIds: string[] },
  code: string
): Promise<RedeemedGroup | undefined> {
  const invite = await findInviteByCode(trx, code)
  if (invite == null || inviteProblem(invite) != null) return undefined
  const used = await trx
    .selectFrom('invite_redemptions')
    .select('id')
    .where('invite_id', '=', invite.id)
    .where('user_id', 'in', person.userIds)
    .executeTakeFirst()
  const redeemed = await redeemGroupInvite(trx, actor, invite)
  if (redeemed != null && used == null) await clearIncorrect(trx, person.userId)
  return redeemed
}

/**
 * Takes up a code of six Base58 characters for whoever is signed in: a game's,
 * or a group's own that has that shape. One transaction holds the account's
 * attempts, so codes sent at once are checked one after another.
 *
 * - During a wait nothing is checked or counted: 429, with the seconds left.
 * - A game's code this person has used answers as it did, expired or not.
 * - Any other that no longer works is incorrect, whether or not there ever was
 *   one: it is counted, and the one 404 says no more than that, with the
 *   seconds of the wait when it starts one.
 */
export async function redeemCode(
  db: Kysely<Database>,
  actor: Actor,
  code: string,
  now = new Date()
): Promise<RedeemedCode> {
  const answer = await atomic(
    db,
    async (trx): Promise<RedeemedCode | { waitSec: number }> => {
      const person = await onePerson(trx, actor.userId)
      const { userId } = person
      const waitUntil = await lockAttempts(trx, userId)
      if (waitUntil != null && waitUntil > now)
        throw new HttpError(
          'rateLimited',
          'Too many incorrect invite codes. Try again later.',
          {
            reason: 'inviteCodeWait',
            retryAfterSec: Math.ceil(
              (waitUntil.getTime() - now.getTime()) / 1000
            )
          }
        )

      const game = await gameOfCode(trx, code)
      if (game != null) {
        const scope = { kind: 'game' as const, id: game.id, name: game.name }
        const used = await trx
          .selectFrom('game_invite_redemptions')
          .select('code')
          .where('code', '=', code)
          .where('user_id', 'in', person.userIds)
          .executeTakeFirst()
        if (used != null) return { granted: false, scope }
        if (game.expiresAt > now) {
          const granted = await grantGame(trx, game.id, userId)
          await trx
            .insertInto('game_invite_redemptions')
            .values({ code, user_id: userId })
            .execute()
          await clearIncorrect(trx, userId)
          return { granted, scope }
        }
      }
      return (
        (await redeemGroupCode(trx, actor, person, code)) ?? {
          waitSec: await countIncorrect(trx, userId, code, now)
        }
      )
    }
  )
  // Thrown once the count is committed.
  if ('waitSec' in answer)
    throw new HttpError(
      'notFound',
      'This invite code is not valid.',
      answer.waitSec === 0 ? undefined : { retryAfterSec: answer.waitSec }
    )
  return answer
}
