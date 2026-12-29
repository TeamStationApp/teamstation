import type { Kysely } from 'kysely'

import { notFound } from '../../common/errors'
import type { CreateSeasonPlayer } from '../../common/seasons'
import { lockPlayerEdits } from '../admin/people'
import {
  creationReceipt,
  heldCreation,
  keepCreation,
  namedPlayer
} from '../assessments/namedPlayer'
import type { Actor } from '../auth/sessions'
import { lockKeys, lockKeysShared } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { requireSeasonAdmin } from '../groups/rights'
import { leaguePeopleAmong } from '../users/seasonCandidates'
import { enrollInSeason, inSeason } from './players'

/**
 * Puts one player in a season: somebody of the league by id, or by name one
 * it may not have yet (`namedPlayer`). A name sent again under its operation
 * id answers the player it made, and enrolls nobody. `added` is whether they
 * were not added to the season before.
 *
 * It shares the parent graph's lock, so the season stays while it runs, and
 * the player lock, so no merge moves the person between the check and the
 * write. A named player holds the league's enrollment lock too, so two tries
 * at once queue and the second finds the first's receipt.
 */
export async function addSeasonPlayer(
  db: Kysely<Database>,
  actor: Actor,
  seasonId: string,
  player: { userId: string } | CreateSeasonPlayer
): Promise<{ userId: string; added: boolean }> {
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await lockPlayerEdits(trx)
    const leagueId = await requireSeasonAdmin(trx, actor, seasonId)
    const enroll = async (
      userId: string
    ): Promise<{ userId: string; added: boolean }> => ({
      userId,
      added: (await enrollInSeason(trx, seasonId, [userId])).length > 0
    })
    if ('userId' in player) {
      const { userId } = player
      // Nobody the league does not know is brought in by an id alone.
      if (
        !(await leaguePeopleAmong(trx, leagueId, [userId])).has(userId) &&
        !(await inSeason(trx, seasonId, [userId])).has(userId)
      )
        throw notFound('Choose a player of this league')
      return await enroll(userId)
    }
    await lockKeys(trx, ['assessment-enrollment:' + leagueId])
    const { name, operationId, ...choice } = player
    const receipt = creationReceipt(['season-player', seasonId, operationId], {
      name,
      ...choice
    })
    const held = await heldCreation(trx, actor, receipt)
    if (held != null) return { userId: held, added: false }
    const userId = await namedPlayer(
      trx,
      actor,
      leagueId,
      name,
      choice,
      seasonId
    )
    await keepCreation(trx, actor, receipt, userId)
    return await enroll(userId)
  })
}
