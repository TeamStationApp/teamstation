import type { Kysely } from 'kysely'

import { notFound } from '../../common/errors'
import type {
  SeasonPlayerChanges,
  SeasonPlayersSaved
} from '../../common/seasons'
import type { Actor } from '../auth/sessions'
import { lockKeysShared } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import type { ClaimKey } from '../db/syncIdempotency'
import { requireSeasonAdmin } from '../groups/rights'
import { shortNamesOf } from '../users/nameBook'
import { readerOf } from '../users/readerNames'
import { leaguePeopleAmong } from '../users/seasonCandidates'
import { UnresolvedAccount } from '../users/survivors'
import {
  adminReadsInFull,
  enrollInSeason,
  inSeason,
  takeOutOfSeason
} from './players'

/**
 * A season's Save: takes people out of it and then puts people in, all of
 * them or none, in the same statements however many there are. The checks are
 * those of one player's removal and add, and a refusal names whom it is
 * about. Somebody in the season already is not added twice and somebody out
 * of it is left. A removal of somebody a team of the season also has is
 * refused once it was made, so a Save sent again needs its request key to be
 * answered as it first was: `claim` keeps that answer as the Save writes.
 */
export async function saveSeasonPlayers(
  db: Kysely<Database>,
  actor: Actor,
  seasonId: string,
  { add, remove }: SeasonPlayerChanges,
  claim?: ClaimKey
): Promise<SeasonPlayersSaved> {
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    const leagueId = await requireSeasonAdmin(trx, actor, seasonId)
    // `inFull` for the season's own people alone: an id from outside the
    // league is named as the reader reads that person anywhere.
    const naming =
      (inFull: boolean) =>
      async (userId: string, reason: string): Promise<string> => {
        try {
          const names = await shortNamesOf(trx, [userId], {
            reader: readerOf(actor),
            ...(inFull && { readsFull: adminReadsInFull })
          })
          const name = names.get(userId) ?? ''
          return name === '' ? reason : `${name}: ${reason}`
        } catch (error) {
          // An id nobody has is refused without a name.
          if (error instanceof UnresolvedAccount) return reason
          throw error
        }
      }
    const removed = await takeOutOfSeason(trx, seasonId, remove, naming(true))
    const known = await leaguePeopleAmong(trx, leagueId, add)
    const others = add.filter(userId => !known.has(userId))
    const held = await inSeason(trx, seasonId, others)
    const stranger = others.find(userId => !held.has(userId))
    if (stranger != null)
      throw notFound(
        await naming(false)(stranger, 'Choose a player of this league')
      )
    const saved = { added: await enrollInSeason(trx, seasonId, add), removed }
    await claim?.(trx, { answer: { status: 200, body: saved } })
    return saved
  })
}
