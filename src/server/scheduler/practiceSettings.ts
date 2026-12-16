import type { Kysely } from 'kysely'

import { badRequest } from '../../common/errors'
import {
  asPracticeSettings,
  checkPracticeHorizon,
  type PracticeSettings
} from '../../common/practiceSettings'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { datesOf } from '../venues/venues'
import { seasonLeagueId } from './setup'

type Db = Kysely<Database>

export async function practiceSettingsOf(
  db: Db,
  seasonId: string
): Promise<PracticeSettings> {
  const row = await db
    .selectFrom('season_practice_settings')
    .select([
      'field_ids',
      'practice_minutes',
      'same_slot',
      'share_teams',
      'blocks',
      'blackouts',
      'timed_blackouts'
    ])
    .where('season_id', '=', seasonId)
    .executeTakeFirst()
  return asPracticeSettings(
    row == null
      ? {}
      : {
          fieldIds: row.field_ids,
          practiceMinutes: row.practice_minutes,
          sameSlot: row.same_slot,
          shareTeams: row.share_teams,
          blocks: row.blocks,
          blackouts: datesOf(row.blackouts),
          timedBlackouts: row.timed_blackouts ?? []
        }
  )
}

/** Store a whole practice configuration while sharing the league setup lock with other edits. */
export async function savePracticeSettings(
  db: Db,
  actor: Actor,
  seasonId: string,
  raw: unknown,
  clock: Clock = realClock
): Promise<PracticeSettings> {
  return await atomic(db, async trx => {
    const leagueId = await seasonLeagueId(trx, seasonId)
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    let settings: PracticeSettings
    try {
      settings = asPracticeSettings(raw)
      checkPracticeHorizon(settings.blocks)
    } catch (error) {
      if (error instanceof TypeError) throw badRequest(error.message)
      throw error
    }
    await lockKeys(trx, [`schedule-setup:${leagueId}`])
    if (settings.fieldIds.length > 0) {
      const fields = await trx
        .selectFrom('venue_fields')
        .select('id')
        .where('id', 'in', settings.fieldIds)
        .where('deleted_at', 'is', null)
        .orderBy('id')
        .forShare()
        .execute()
      if (fields.length !== settings.fieldIds.length)
        throw badRequest('Choose available fields for practices')
    }
    const values = {
      field_ids: settings.fieldIds,
      practice_minutes: settings.practiceMinutes,
      same_slot: settings.sameSlot,
      share_teams: settings.shareTeams,
      blocks: JSON.stringify(settings.blocks),
      blackouts: settings.blackouts,
      timed_blackouts: JSON.stringify(settings.timedBlackouts),
      updated_at: clock.now()
    }
    await trx
      .insertInto('season_practice_settings')
      .values({ season_id: seasonId, ...values })
      .onConflict(oc => oc.column('season_id').doUpdateSet(values))
      .execute()
    return settings
  })
}
