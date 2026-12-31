import type { Kysely } from 'kysely'

import { badRequest, gone } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import {
  asPracticeSettings,
  asSubmittedPracticeSettings,
  checkPracticeHorizon,
  filledPracticeSettings,
  losesDivisionWide,
  type PracticeSettings,
  type SubmittedPracticeSettings,
  type TeamPreferences
} from '../../common/practiceSettings'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { claimCounts } from '../venues/ownership'
import { datesOf } from '../venues/venues'
import { divisionLeagueId } from './setup'

type Db = Kysely<Database>

export async function practiceSettingsOf(
  db: Db,
  divisionId: string
): Promise<PracticeSettings> {
  return (await practiceSettingsOfAll(db, [divisionId])).get(divisionId)!
}

/** Each division's practice settings, by id, from one read. */
export async function practiceSettingsOfAll(
  db: Db,
  divisionIds: readonly string[]
): Promise<Map<string, PracticeSettings>> {
  if (divisionIds.length === 0) return new Map()
  const rows = await db
    .selectFrom('division_practice_settings')
    .select([
      'division_id',
      'field_ids',
      'blocks',
      'blackouts',
      'timed_blackouts',
      'team_preferences',
      'field_ranks'
    ])
    .where('division_id', 'in', divisionIds)
    .execute()
  const saved = new Map(rows.map(row => [row.division_id, row]))
  return new Map(
    divisionIds.map(id => {
      const row = saved.get(id)
      return [
        id,
        asPracticeSettings(
          row == null
            ? { fieldRanks: {} }
            : {
                fieldIds: row.field_ids,
                blocks: row.blocks,
                blackouts: datesOf(row.blackouts),
                timedBlackouts: row.timed_blackouts ?? [],
                teamPreferences: row.team_preferences ?? {},
                fieldRanks: row.field_ranks ?? {}
              }
        )
      ]
    })
  )
}

/**
 * The fields a practices screen added since its last answer, when the save
 * names them. A caller that leaves them out is answered as before.
 */
function addedFieldIdsOf(raw: unknown): string[] | undefined {
  if (!isRecord(raw) || raw.addedFieldIds == null) return undefined
  const { addedFieldIds } = raw
  if (
    !Array.isArray(addedFieldIds) ||
    !addedFieldIds.every(
      (id: unknown): id is string =>
        typeof id === 'string' && id.trim().length > 0
    )
  )
    throw new TypeError('Choose added practice fields')
  return addedFieldIds
}

/**
 * Adds the fields of venues the league does not own to its list of added
 * fields, where they are not yet, so a field a division practises on is one
 * the setup lists and its use switch reads on. Given the fields the save
 * added, such a field the league lists nowhere, the division does not
 * practise on and the save did not add is stale, from a screen that read
 * before another admin turned it off: it is not listed, and is answered
 * for the save to leave out. At most four reads by key and one write,
 * whatever the league's history.
 */
async function listFields(
  db: Db,
  leagueId: string,
  divisionId: string,
  fields: Array<{ id: string; venue_id: string }>,
  addedFieldIds: string[] | undefined,
  clock: Clock
): Promise<string[]> {
  const claims = await db
    .selectFrom('venue_claims')
    .selectAll()
    .where('venue_id', 'in', [...new Set(fields.map(field => field.venue_id))])
    .where('league_id', '=', leagueId)
    .where('status', 'in', ['pending', 'approved'])
    .execute()
  const owned = new Set(
    claims
      .filter(claim => claimCounts(claim, clock))
      .map(claim => claim.venue_id)
  )
  const setup = await db
    .selectFrom('league_schedule_setups')
    .select(['added_field_ids', 'field_ids'])
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  const listed = setup?.added_field_ids ?? []
  const run = setup?.field_ids ?? []
  const others = fields
    .filter(field => !owned.has(field.venue_id))
    .map(field => field.id)
  const unknown =
    addedFieldIds == null
      ? []
      : others.filter(
          id =>
            !listed.includes(id) &&
            !run.includes(id) &&
            !addedFieldIds.includes(id)
        )
  const practised =
    unknown.length === 0
      ? []
      : ((
          await db
            .selectFrom('division_practice_settings')
            .select('field_ids')
            .where('division_id', '=', divisionId)
            .executeTakeFirst()
        )?.field_ids ?? [])
  const stale = unknown.filter(id => !practised.includes(id))
  const joining = others.filter(
    id => !listed.includes(id) && !stale.includes(id)
  )
  if (joining.length === 0) return stale
  const values = {
    added_field_ids: [...listed, ...joining],
    updated_at: clock.now()
  }
  await db
    .insertInto('league_schedule_setups')
    .values({ league_id: leagueId, ...values })
    .onConflict(oc => oc.column('league_id').doUpdateSet(values))
    .execute()
  return stale
}

/** Whether a save leaves out what this app always sends, as an older app's does. */
function leavesOut({
  blocks,
  teamPreferences,
  fieldRanks
}: SubmittedPracticeSettings): boolean {
  return (
    teamPreferences == null ||
    fieldRanks == null ||
    blocks.some(
      block =>
        block.practiceMinutes == null ||
        block.sameSlot == null ||
        block.shareTeams == null
    )
  )
}

/** The preferences of the division's own teams: any other team's is dropped. */
async function ownPreferences(
  db: Db,
  divisionId: string,
  preferences: TeamPreferences
): Promise<TeamPreferences> {
  const teamIds = Object.keys(preferences)
  if (teamIds.length === 0) return preferences
  const rows = await db
    .selectFrom('division_teams')
    .select('team_id')
    .where('division_id', '=', divisionId)
    .where('active', '=', true)
    .union(
      db
        .selectFrom('division_team_parents')
        .select('team_id')
        .where('division_id', '=', divisionId)
    )
    .execute()
  const own = new Set(rows.map(row => row.team_id))
  return Object.fromEntries(
    Object.entries(preferences).filter(([teamId]) => own.has(teamId))
  )
}

/** Store a whole practice configuration while sharing the league setup lock with other edits. */
export async function savePracticeSettings(
  db: Db,
  actor: Actor,
  divisionId: string,
  raw: unknown,
  clock: Clock = realClock
): Promise<PracticeSettings> {
  return await atomic(db, async trx => {
    const leagueId = await divisionLeagueId(trx, divisionId)
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    let sent: SubmittedPracticeSettings
    let addedFieldIds: string[] | undefined
    try {
      sent = asSubmittedPracticeSettings(raw)
      addedFieldIds = addedFieldIdsOf(raw)
      checkPracticeHorizon(sent.blocks)
    } catch (error) {
      if (error instanceof TypeError) throw badRequest(error.message)
      throw error
    }
    await lockKeys(trx, [`schedule-setup:${leagueId}`])
    const stored = leavesOut(sent)
      ? await practiceSettingsOf(trx, divisionId)
      : undefined
    // Refused, as an older app's build is, rather than answered as saved.
    if (stored != null && losesDivisionWide(sent, stored))
      throw gone(
        'Update the app or open TeamStation on the web to change how long practices are, their day or how many teams share them. Each date window has its own now.'
      )
    let settings = filledPracticeSettings(sent, stored)
    settings = {
      ...settings,
      teamPreferences: await ownPreferences(
        trx,
        divisionId,
        settings.teamPreferences
      )
    }
    if (settings.fieldIds.length > 0) {
      const fields = await trx
        .selectFrom('venue_fields')
        .select(['id', 'venue_id'])
        .where('id', 'in', settings.fieldIds)
        .where('deleted_at', 'is', null)
        .orderBy('id')
        .forShare()
        .execute()
      if (fields.length !== settings.fieldIds.length)
        throw badRequest('Choose available fields for practices')
      const stale = await listFields(
        trx,
        leagueId,
        divisionId,
        fields,
        addedFieldIds,
        clock
      )
      if (stale.length > 0)
        settings = {
          ...settings,
          fieldIds: settings.fieldIds.filter(id => !stale.includes(id))
        }
    }
    const values = {
      field_ids: settings.fieldIds,
      blocks: JSON.stringify(settings.blocks),
      blackouts: settings.blackouts,
      timed_blackouts: JSON.stringify(settings.timedBlackouts),
      team_preferences: JSON.stringify(settings.teamPreferences),
      // Left out of the save, the stored numbers stay as they are.
      ...(sent.fieldRanks === undefined
        ? {}
        : { field_ranks: JSON.stringify(sent.fieldRanks) }),
      updated_at: clock.now()
    }
    await trx
      .insertInto('division_practice_settings')
      .values({ division_id: divisionId, ...values })
      .onConflict(oc => oc.column('division_id').doUpdateSet(values))
      .execute()
    return settings
  })
}
