import type { Kysely, Transaction } from 'kysely'

import {
  conflict,
  forbidden,
  type HttpError,
  notFound
} from '../../common/errors'
import { canSeePerson, guardsPerson, visibleScopes } from '../access'
import { refuseGuardianAndPlayer } from '../account/mergeAccounts'
import { closeInto, onePerson } from '../admin/people'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { approvesForPlayer, hasGuardian } from '../groups/requests'
import { currentActor } from '../groups/rights'
import { teamsOf } from '../routes/players'

/** Two player records that are one person. */
export interface MemberMerge {
  keepUserId: string
  closeUserId: string
}

/**
 * Merges two player records at once: `closeUserId` closes into `keepUserId`,
 * and `record` writes in the same transaction. One person's word is enough,
 * and they must speak for both records in one way: as a guardian of both; as
 * somebody who coaches or administers a team of each, while neither has a
 * guardian who can act; or as a site administrator. A guardian of one who
 * coaches the other's team may not. The records of a guardian and their player,
 * as a roster import makes them for a parent with no address, are never one.
 */
export async function mergeMembers(
  db: Kysely<Database>,
  actor: Actor,
  merge: MemberMerge,
  record: (trx: Transaction<Database>) => Promise<void>
): Promise<void> {
  await requireMayMerge(db, actor, merge)
  await atomic(db, async trx => {
    const { closed } = await closeInto(
      trx,
      merge.closeUserId,
      merge.keepUserId,
      {
        bounded: true,
        // A guardian, or another merge, may have come in between.
        afterLocks: async () => {
          await requireMayMerge(trx, actor, merge)
        }
      }
    )
    if (!closed) throw conflict('These records are already one person')
    await record(trx)
  })
}

/** What is asked of one of the two records. */
export interface MergingRecord {
  /** Whether the caller may see them. */
  seen: boolean
  /** What the caller speaks for them as, or null when they may not. */
  spokenForAs: 'administrator' | 'guardian' | 'staff' | null
  merged: boolean
  signsIn: boolean
}

/**
 * Why two records may not be merged, or undefined when they may. A record the
 * caller cannot see is as good as none, so that comes before anything else
 * about it.
 */
export function memberMergeRefusal(
  merge: MemberMerge,
  records: readonly MergingRecord[]
): HttpError | undefined {
  if (merge.keepUserId === merge.closeUserId)
    return conflict('Choose two different player records')
  if (records.length < 2 || records.some(record => !record.seen))
    return notFound()
  const [{ spokenForAs }] = records
  if (
    spokenForAs == null ||
    records.some(record => record.spokenForAs !== spokenForAs)
  )
    return forbidden(
      'Only a guardian of both players can merge them, or a coach of both when neither has a guardian'
    )
  if (records.some(record => record.merged))
    return conflict('One of these records was already merged into another')
  if (records.some(record => record.signsIn))
    return conflict(
      'One of these people signs in, so they merge their own accounts'
    )
}

async function requireMayMerge(
  db: Kysely<Database>,
  actor: Actor,
  merge: MemberMerge
): Promise<void> {
  const fresh = await currentActor(db, actor)
  const rows = await db
    .selectFrom('users')
    .select(['id', 'login_enabled as signsIn', 'merged_into as mergedInto'])
    .where('id', 'in', [merge.keepUserId, merge.closeUserId])
    .execute()
  const scopes = await visibleScopes(db, fresh.userId, fresh.isAdmin)
  const records: MergingRecord[] = []
  for (const { id, signsIn, mergedInto } of rows) {
    const person = await onePerson(db, id)
    const own =
      person.userId === fresh.userId ||
      (await guardsPerson(db, scopes, fresh.userId, person))
    records.push({
      seen: canSeePerson(scopes, own, await teamsOf(db, person.userIds)),
      spokenForAs: await speaksAs(db, fresh, id),
      merged: mergedInto != null,
      signsIn
    })
  }
  const refused = memberMergeRefusal(merge, records)
  if (refused != null) throw refused
  await refuseGuardianAndPlayer(db, merge.keepUserId, merge.closeUserId)
}

/**
 * What the caller speaks for one record as (`approvesForPlayer`), or null
 * when they may not. Once a record has a guardian who can act, only a guardian
 * of theirs speaks for it, so the record itself says which of the two it is.
 */
async function speaksAs(
  db: Kysely<Database>,
  actor: Actor,
  playerUserId: string
): Promise<MergingRecord['spokenForAs']> {
  if (!(await approvesForPlayer(db, actor, playerUserId))) return null
  if (actor.isAdmin) return 'administrator'
  return (await hasGuardian(db, playerUserId)) ? 'guardian' : 'staff'
}
