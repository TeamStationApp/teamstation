import { type Kysely, sql, type Transaction } from 'kysely'

import { badRequest, notFound } from '../../common/errors'
import {
  asRegistrationBirthDate,
  type LeaguePlayerRegistration
} from '../../common/leagueAge'
import { lockPlayerEdits } from '../admin/people'
import type { Actor } from '../auth/sessions'
import { lockKeys, lockKeysShared } from '../db/advisoryLocks'
import { anyOf } from '../db/anyOf'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { requireGroupAdmin } from '../groups/rights'
import { adminReadsInFull } from '../seasons/players'
import { shortNamesOf } from '../users/nameBook'
import { readerOf } from '../users/readerNames'
import { survivorsOf } from '../users/survivors'
import { eligiblePoolPlayerOne, expectedVersion } from './access'

interface StoredRegistration {
  survivor: string
  userId: string
  birthDate: string | null
  version: number
}

/** Only this league's registrations for the requested people, including merged rows. */
async function familyRecords(
  db: Kysely<Database>,
  leagueId: string,
  survivors: string[]
): Promise<StoredRegistration[]> {
  const result =
    await sql<StoredRegistration>`with recursive family(survivor, id) as (
    select id, id from unnest(${survivors}::text[]) as person(id)
    union all select f.survivor, u.id from family f join users u on u.merged_into = f.id
  ) select f.survivor, r.user_id as "userId", to_char(r.birth_date, 'YYYY-MM-DD') as "birthDate", r.version
    from family f join league_player_registrations r on r.user_id = f.id and r.league_id = ${leagueId}`.execute(
      db
    )
  return result.rows
}

function registration(
  survivor: string,
  records: StoredRegistration[]
): LeaguePlayerRegistration {
  const current = records.find(row => row.userId === survivor)
  const dates = new Set(records.map(row => row.birthDate))
  return {
    birthDate:
      current != null
        ? current.birthDate
        : dates.size === 1
          ? records[0].birthDate
          : null,
    // A merged registration or any intervening date edit invalidates a prior version.
    version: records.reduce((sum, row) => sum + row.version, 0)
  }
}

/**
 * Each person's registration in this league, merged rows included. Pass
 * `survivors: true` when every id is already its own survivor (an open,
 * unmerged row, as `survivorsOf` answers) to skip resolving them again.
 */
export async function readPlayerRegistrations(
  db: Kysely<Database>,
  leagueId: string,
  userIds: readonly string[],
  options: { survivors?: boolean } = {}
): Promise<Map<string, LeaguePlayerRegistration>> {
  if (userIds.length === 0) return new Map()
  const survivors =
    options.survivors === true
      ? new Map(userIds.map((id): [string, string] => [id, id]))
      : await survivorsOf(db, [...userIds])
  const records = await recordsBySurvivor(db, leagueId, [
    ...new Set(survivors.values())
  ])
  return new Map(
    [...survivors].map(([id, survivor]) => [
      id,
      registration(survivor, records.get(survivor) ?? [])
    ])
  )
}

async function recordsBySurvivor(
  db: Kysely<Database>,
  leagueId: string,
  survivors: string[]
): Promise<Map<string, StoredRegistration[]>> {
  const records = new Map<string, StoredRegistration[]>()
  for (const row of await familyRecords(db, leagueId, survivors)) {
    const group = records.get(row.survivor)
    if (group == null) records.set(row.survivor, [row])
    else group.push(row)
  }
  return records
}

/**
 * `savePlayerRegistration` for several distinct people at once, without a
 * version check: one merge walk, one read, one delete and one insert however
 * many there are. Caller holds the same locks.
 */
export async function savePlayerRegistrations(
  trx: Transaction<Database>,
  leagueId: string,
  entries: ReadonlyArray<{ userId: string; birthDate: string | null }>
): Promise<void> {
  if (entries.length === 0) return
  const survivors = await survivorsOf(
    trx,
    entries.map(entry => entry.userId)
  )
  const wanted = new Map<string, string | null>()
  for (const entry of entries)
    wanted.set(survivors.get(entry.userId)!, entry.birthDate)
  const records = await recordsBySurvivor(trx, leagueId, [...wanted.keys()])
  const replaced: string[] = []
  const rows: Array<{
    league_id: string
    user_id: string
    birth_date: string | null
    version: number
  }> = []
  for (const [survivor, birthDate] of wanted) {
    const own = records.get(survivor) ?? []
    const current = registration(survivor, own)
    if (
      own.length === 1 &&
      own[0].userId === survivor &&
      current.birthDate === birthDate
    )
      continue
    // Replace inherited answers together. A later merge cannot revive a superseded date.
    replaced.push(...own.map(row => row.userId))
    rows.push({
      league_id: leagueId,
      user_id: survivor,
      birth_date: birthDate,
      version: current.version + 1
    })
  }
  if (replaced.length > 0)
    await trx
      .deleteFrom('league_player_registrations')
      .where('league_id', '=', leagueId)
      .where('user_id', '=', anyOf(replaced))
      .execute()
  if (rows.length > 0)
    await trx.insertInto('league_player_registrations').values(rows).execute()
}

/** Caller holds the shared person-merge lock and exclusive league enrollment lock. */
export async function savePlayerRegistration(
  trx: Transaction<Database>,
  leagueId: string,
  userId: string,
  birthDate: string | null,
  version?: number
): Promise<LeaguePlayerRegistration> {
  const survivor = (await survivorsOf(trx, [userId])).get(userId)!
  const records = await familyRecords(trx, leagueId, [survivor])
  const current = registration(survivor, records)
  if (
    records.length === 1 &&
    records[0].userId === survivor &&
    current.birthDate === birthDate
  )
    return current
  if (version !== undefined) expectedVersion(version, current.version)
  // Replace inherited answers together. A later merge cannot revive a superseded date.
  if (records.length > 0) {
    await trx
      .deleteFrom('league_player_registrations')
      .where('league_id', '=', leagueId)
      .where(
        'user_id',
        'in',
        records.map(row => row.userId)
      )
      .execute()
  }
  const next = { birthDate, version: current.version + 1 }
  await trx
    .insertInto('league_player_registrations')
    .values({
      league_id: leagueId,
      user_id: survivor,
      birth_date: birthDate,
      version: next.version
    })
    .execute()
  return next
}

export async function leaguePlayerRegistration(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  userId: string,
  update?: Record<string, unknown>,
  includePlayer = false
): Promise<LeaguePlayerRegistration & { playerName?: string }> {
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    await lockPlayerEdits(trx)
    if (update != null)
      await lockKeys(trx, ['assessment-enrollment:' + leagueId])
    const exists = await trx
      .selectFrom('users')
      .select('id')
      .where('id', '=', userId)
      .executeTakeFirst()
    if (exists == null) throw notFound()
    const survivor = (await survivorsOf(trx, [userId])).get(userId)!
    const eligible = await trx
      .selectFrom('users')
      .select('id')
      .where('id', '=', survivor)
      .where(eligiblePoolPlayerOne(leagueId))
      .executeTakeFirst()
    if (eligible == null) throw notFound()
    if (update == null) {
      const current = (
        await readPlayerRegistrations(trx, leagueId, [survivor], {
          survivors: true
        })
      ).get(survivor)!
      if (!includePlayer) return current
      const names = await shortNamesOf(trx, [survivor], {
        reader: readerOf(actor),
        readsFull: adminReadsInFull
      })
      return { ...current, playerName: names.get(survivor)! }
    }
    if (
      typeof update.version !== 'number' ||
      !Number.isSafeInteger(update.version) ||
      update.version < 0
    )
      throw badRequest('Supply the registration version last read.')
    return await savePlayerRegistration(
      trx,
      leagueId,
      survivor,
      asRegistrationBirthDate(update.birthDate),
      update.version
    )
  })
}
