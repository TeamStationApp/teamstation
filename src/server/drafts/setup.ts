import type { Kysely, Transaction } from 'kysely'

import {
  type DraftMetricMapping,
  draftRatings
} from '../../common/draftRatings'
import { badRequest, conflict, notFound } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import type { DraftState, ImportPreview } from '../../common/leagueDrafts'
import { asPlayerSettingsName } from '../../common/playerSettings'
import {
  eligiblePoolPlayer,
  expectedVersion,
  lockedAssessment
} from '../assessments/access'
import { draftTeamEligible } from '../assessments/candidates'
import { readDraftSource } from '../assessments/results'
import type { Actor } from '../auth/sessions'
import { lockKeys, lockKeysShared } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { requireGroupAdmin } from '../groups/rights'
import { createPlayerIdentity } from '../teams/addPlayers'
import { projectPool } from './board'
import { advanceDraft, type DraftRow, lockedDraft } from './turns'

function ids(value: unknown, label: string): string[] {
  if (
    !Array.isArray(value) ||
    value.some(id => typeof id !== 'string' || id.length === 0) ||
    new Set(value).size !== value.length
  )
    throw badRequest('Select distinct ' + label)
  return value as string[]
}

export async function createDraft(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  data: Record<string, unknown>
): Promise<{ id: string }> {
  const { id, seasonId } = data
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (
    typeof id !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,90}$/.test(id) ||
    typeof seasonId !== 'string' ||
    name.length === 0 ||
    name.length > 180
  )
    throw badRequest('A draft needs an ID, a name and one league season')
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    const season = await trx
      .selectFrom('seasons')
      .select('id')
      .where('id', '=', seasonId)
      .where('league_id', '=', leagueId)
      .forShare()
      .executeTakeFirst()
    if (season == null) throw notFound()
    await lockKeys(trx, ['draft-create:' + id])
    const existing = await trx
      .selectFrom('league_drafts')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst()
    if (existing != null) {
      if (
        existing.league_id !== leagueId ||
        existing.season_id !== seasonId ||
        existing.name !== name
      )
        throw conflict('Draft ID is in use')
      return { id }
    }
    await trx
      .insertInto('league_drafts')
      .values({ id, name, league_id: leagueId, season_id: seasonId })
      .execute()
    return { id }
  })
}

async function adminSetup(
  trx: Transaction<Database>,
  actor: Actor,
  leagueId: string,
  id: string
): Promise<DraftRow> {
  await lockKeysShared(trx, ['creation:parent-graph'])
  await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
  const draft = await lockedDraft(trx, leagueId, id, true)
  if (draft.state !== 'setup') throw conflict('Draft setup is complete')
  return draft
}

async function preview(
  trx: Transaction<Database>,
  actor: Actor,
  draft: DraftRow,
  assessmentIds: string[]
): Promise<ImportPreview> {
  const current = await trx
    .selectFrom('draft_players')
    .select('user_id')
    .where('draft_id', '=', draft.id)
    .execute()
  const pool = new Set(current.map(p => p.user_id))
  const rows = new Map<string, ImportPreview['players'][number]>()
  const sources: ImportPreview['sources'] = []
  const results = []
  for (const id of [...assessmentIds].sort()) {
    const record = await lockedAssessment(trx, draft.league_id, id, false)
    if (record.state === 'setup')
      throw conflict('Choose an open, completed or closed assessment')
    sources.push({
      id,
      name: record.name,
      version: record.version,
      state: record.state
    })
    const selected = await trx
      .selectFrom('assessment_players')
      .select('user_id')
      .where('assessment_id', '=', id)
      .execute()
    if (selected.length === 0) continue
    const result = await readDraftSource(
      trx,
      actor,
      draft.league_id,
      id,
      selected.map(p => p.user_id)
    )
    results.push(result)
    for (const p of result.players) {
      const row = rows.get(p.userId) ?? {
        userId: p.userId,
        name: p.name,
        inPool: pool.has(p.userId),
        sources: []
      }
      row.sources.push({ id, number: p.number })
      rows.set(p.userId, row)
    }
  }
  const players = [...rows.values()].sort((a, b) => {
    const byName = a.name.localeCompare(b.name)
    return byName !== 0 ? byName : a.userId.localeCompare(b.userId)
  })
  return { sources, players, metrics: draftRatings(players, results).metrics }
}

export async function previewImport(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  body: Record<string, unknown>
): Promise<ImportPreview> {
  return await atomic(
    db,
    async trx =>
      await preview(
        trx,
        actor,
        await adminSetup(trx, actor, leagueId, id),
        ids(body.assessmentIds, 'assessments')
      )
  )
}

async function importPlayers(
  trx: Transaction<Database>,
  actor: Actor,
  draft: DraftRow,
  data: Record<string, unknown>
): Promise<void> {
  const review = await preview(
    trx,
    actor,
    draft,
    ids(data.assessmentIds, 'assessments')
  )
  const versions = data.sourceVersions
  if (
    !isRecord(versions) ||
    review.sources.some(s => versions[s.id] !== s.version)
  )
    throw conflict('The assessment pool changed. Review the import again.')
  const selected = ids(data.playerIds, 'players')
  if (selected.length === 0) throw badRequest('Choose players to import')
  const byId = new Map(review.players.map(p => [p.userId, p]))
  for (const userId of selected) {
    const player = byId.get(userId)
    if (player == null)
      throw conflict('A selected player is no longer in these assessments')
    await trx
      .insertInto('draft_players')
      .values({ draft_id: draft.id, user_id: userId })
      .onConflict(oc => oc.doNothing())
      .execute()
    await trx
      .insertInto('draft_player_sources')
      .values(
        player.sources.map(s => ({
          draft_id: draft.id,
          user_id: userId,
          assessment_id: s.id
        }))
      )
      .onConflict(oc => oc.doNothing())
      .execute()
  }
}

async function saveTeams(
  trx: Transaction<Database>,
  draft: DraftRow,
  data: Record<string, unknown>
): Promise<void> {
  const teams = ids(data.teamIds, 'teams')
  const proxies = new Set(ids(data.proxyTeamIds ?? [], 'proxy teams'))
  if ([...proxies].some(t => !teams.includes(t)))
    throw badRequest('Choose a participating team for proxy')
  if (teams.length > 0) {
    const eligible = await trx
      .selectFrom('teams')
      .select('id')
      .where(draftTeamEligible(draft.league_id, draft.season_id))
      .where('id', 'in', teams)
      .execute()
    if (eligible.length !== teams.length)
      throw badRequest('Choose active teams from this league and season')
  }
  await trx.deleteFrom('draft_teams').where('draft_id', '=', draft.id).execute()
  if (teams.length > 0)
    await trx
      .insertInto('draft_teams')
      .values(
        teams.map((teamId, position) => ({
          draft_id: draft.id,
          team_id: teamId,
          position,
          allow_proxy: proxies.has(teamId)
        }))
      )
      .execute()
}

async function mapMetrics(
  trx: Transaction<Database>,
  actor: Actor,
  draft: DraftRow,
  value: unknown
): Promise<void> {
  if (!Array.isArray(value))
    throw badRequest('Select equivalent assessment fields')
  const base = await projectPool(trx, actor, draft, [])
  const definitions = new Set(
    base.metrics.flatMap(m =>
      m.sources.map(s => JSON.stringify([s.assessmentId, s.rating.id]))
    )
  )
  const mapped = new Set<string>()
  const targets = new Set<string>()
  const mappings: DraftMetricMapping[] = []
  for (const raw of value as unknown[]) {
    if (!isRecord(raw)) throw badRequest('Invalid mapping')
    const { assessmentId, ratingId, targetAssessmentId, targetRatingId } = raw
    if (
      typeof assessmentId !== 'string' ||
      typeof ratingId !== 'string' ||
      typeof targetAssessmentId !== 'string' ||
      typeof targetRatingId !== 'string' ||
      assessmentId === targetAssessmentId
    )
      throw badRequest('Map fields across two different assessments')
    const key = JSON.stringify([assessmentId, ratingId])
    const target = JSON.stringify([targetAssessmentId, targetRatingId])
    if (
      !definitions.has(key) ||
      !definitions.has(target) ||
      mapped.has(key) ||
      mapped.has(target) ||
      targets.has(key)
    )
      throw badRequest('Map each source field to one original imported field')
    mapped.add(key)
    targets.add(target)
    mappings.push({
      assessmentId,
      ratingId,
      targetAssessmentId,
      targetRatingId
    })
  }
  try {
    await projectPool(trx, actor, draft, mappings)
  } catch (error) {
    if (error instanceof Error && error.message.includes('same assessment'))
      throw badRequest(error.message)
    throw error
  }
  await trx
    .updateTable('league_drafts')
    .set({ mappings: JSON.stringify(mappings) })
    .where('id', '=', draft.id)
    .execute()
}

export async function editDraftSetup(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  data: Record<string, unknown>
): Promise<{ version: number; state: DraftState }> {
  return await atomic(db, async trx => {
    const draft = await adminSetup(trx, actor, leagueId, id)
    expectedVersion(data.version, draft.version)
    switch (data.action) {
      case 'teams':
        await saveTeams(trx, draft, data)
        break
      case 'import':
        await importPlayers(trx, actor, draft, data)
        break
      case 'mappings':
        await mapMetrics(trx, actor, draft, data.mappings)
        break
      case 'addPlayer': {
        let userId = data.userId
        if (userId != null) {
          if (typeof userId !== 'string' || data.name != null)
            throw badRequest('Choose a single player')
          const player = await trx
            .selectFrom('users')
            .select('id')
            .where('id', '=', userId)
            .where(await eligiblePoolPlayer(trx, actor, leagueId))
            .forShare()
            .executeTakeFirst()
          if (player == null) throw notFound()
        } else {
          let name
          try {
            name = asPlayerSettingsName(data.name)
          } catch {
            throw badRequest('Enter a player name')
          }
          userId = await createPlayerIdentity(trx, name, leagueId)
        }
        await trx
          .insertInto('draft_players')
          .values({ draft_id: id, user_id: userId as string })
          .onConflict(oc => oc.doNothing())
          .execute()
        break
      }
      case 'removePlayer':
        if (typeof data.userId !== 'string') throw badRequest('Choose a player')
        await trx
          .deleteFrom('draft_players')
          .where('draft_id', '=', id)
          .where('user_id', '=', data.userId)
          .execute()
        break
      default:
        throw badRequest('Unknown setup action')
    }
    return await advanceDraft(trx, draft, 'setup')
  })
}
