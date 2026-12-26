import { createHash } from 'node:crypto'

import { type Kysely, type RawBuilder, sql, type Transaction } from 'kysely'

import {
  type DraftMetricMapping,
  draftRatings
} from '../../common/draftRatings'
import { badRequest, conflict, notFound } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import { asRegistrationBirthDate } from '../../common/leagueAge'
import {
  type DraftPickOrder,
  draftPickOrders,
  type DraftState,
  type ImportPreview
} from '../../common/leagueDrafts'
import { nameList } from '../../common/names'
import { asPlayerSettingsName } from '../../common/playerSettings'
import { lockPlayerEdits } from '../admin/people'
import {
  eligiblePoolPlayer,
  expectedVersion,
  lockedAssessment
} from '../assessments/access'
import {
  draftTeamEligible,
  registrationMatches
} from '../assessments/candidates'
import { savePlayerRegistration } from '../assessments/playerRegistrations'
import { readDraftSource } from '../assessments/results'
import type { Actor } from '../auth/sessions'
import { lockKeys, lockKeysShared } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { requireGroupAdmin } from '../groups/rights'
import {
  chosenPeople,
  enrollInSeason,
  requireChosenInSeason,
  seasonChoiceOf
} from '../seasons/players'
import { leagueSeason } from '../seasons/seasons'
import { createPlayerIdentity } from '../teams/addPlayers'
import { survivorsOf } from '../users/survivors'
import { projectPool } from './board'
import {
  advanceDraft,
  type DraftRow,
  lockedDraft,
  poolIds,
  representativeRows
} from './turns'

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
  const pickOrder = draftPickOrder(data.pickOrder ?? 'snake')
  if (
    typeof id !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,90}$/.test(id) ||
    typeof seasonId !== 'string' ||
    seasonId === '' ||
    name.length === 0 ||
    name.length > 180
  )
    throw badRequest('A draft needs an ID, a name and one season of the league')
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    await leagueSeason(trx, leagueId, seasonId)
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
        existing.name !== name ||
        existing.pick_order !== pickOrder
      )
        throw conflict('Draft ID is in use')
      return { id }
    }
    await trx
      .insertInto('league_drafts')
      .values({
        id,
        name,
        league_id: leagueId,
        season_id: seasonId,
        pick_order: pickOrder
      })
      .execute()
    return { id }
  })
}

function draftPickOrder(value: unknown): DraftPickOrder {
  if (!draftPickOrders.includes(value as DraftPickOrder))
    throw badRequest('Choose snake or round_robin pick order')
  return value as DraftPickOrder
}

async function adminSetup(
  trx: Transaction<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  requireSetup = true
): Promise<DraftRow> {
  await lockKeysShared(trx, ['creation:parent-graph'])
  await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
  const draft = await lockedDraft(trx, leagueId, id, true)
  if (requireSetup && draft.state !== 'setup')
    throw conflict('Draft setup is complete')
  return draft
}

/**
 * Whether the draft holds players of the assessment. One of another season
 * then stays open to it: drafts of two divisions could share an assessment
 * before each belonged to a season, and it went to one of them.
 */
async function importedFrom(
  trx: Transaction<Database>,
  draftId: string,
  assessmentId: string
): Promise<boolean> {
  const link = await trx
    .selectFrom('draft_player_sources')
    .select('user_id')
    .where('draft_id', '=', draftId)
    .where('assessment_id', '=', assessmentId)
    .limit(1)
    .executeTakeFirst()
  return link != null
}

async function preview(
  trx: Transaction<Database>,
  actor: Actor,
  draft: DraftRow,
  assessmentIds: string[]
): Promise<ImportPreview> {
  await lockPlayerEdits(trx)
  const current = await poolIds(trx, draft.id)
  const rows = new Map<string, ImportPreview['players'][number]>()
  const sources: ImportPreview['sources'] = []
  const results = []
  for (const id of [...assessmentIds].sort()) {
    const record = await lockedAssessment(trx, draft.league_id, id, false)
    if (
      record.season_id !== draft.season_id &&
      !(await importedFrom(trx, draft.id, id))
    )
      throw badRequest('Choose assessments of this draft’s season')
    if (record.state === 'setup')
      throw conflict('Choose an open or closed assessment')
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
      selected.map(p => p.user_id),
      true
    )
    results.push(result)
  }
  const representatives = representativeRows(
    await survivorsOf(
      trx,
      [
        ...new Set([
          ...current,
          ...results.flatMap(r => r.players.map(p => p.userId))
        ])
      ].sort()
    )
  )
  const present = new Set(current.map(userId => representatives.get(userId)))
  for (const result of results) {
    for (const p of result.players) {
      const userId = representatives.get(p.userId)!
      const row = rows.get(userId) ?? {
        userId,
        name: p.name,
        inPool: present.has(userId),
        sources: []
      }
      row.sources.push({
        id: result.assessment.id,
        number: p.number,
        ...(p.userId !== userId && { sourcePlayerId: p.userId })
      })
      rows.set(userId, row)
    }
  }
  const players = [...rows.values()].sort((a, b) => {
    const byName = a.name.localeCompare(b.name)
    return byName !== 0 ? byName : a.userId.localeCompare(b.userId)
  })
  return {
    sources,
    players,
    metrics: draftRatings(players, results, [], { representatives }).metrics
  }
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
  const links = selected.flatMap(userId => {
    const player = byId.get(userId)
    if (player == null)
      throw conflict('A selected player is no longer in these assessments')
    return player.sources.map(source => ({
      userId: source.sourcePlayerId ?? userId,
      assessmentId: source.id
    }))
  })
  await addToPool(
    trx,
    draft,
    sql`select unnest(${[...new Set(links.map(link => link.userId))]}::text[])`
  )
  await sql`
    insert into draft_player_sources (draft_id, user_id, assessment_id)
      select ${draft.id}, link.user_id, link.assessment_id
        from unnest(
          ${links.map(link => link.userId)}::text[],
          ${links.map(link => link.assessmentId)}::text[]
        ) as link(user_id, assessment_id)
      on conflict do nothing`.execute(trx)
}

/**
 * Puts the accounts `chosen` selects in the draft's pool, and whoever was not
 * in it yet in its season. Says how many joined. One write to each, however
 * many there are; the caller holds off account merges (`lockPlayerEdits`).
 */
async function addToPool(
  trx: Transaction<Database>,
  draft: DraftRow,
  chosen: RawBuilder<unknown>
): Promise<number> {
  const { rows } = await sql<{ user_id: string }>`
    insert into draft_players (draft_id, user_id)
      select ${draft.id}, chosen.id from (${chosen}) as chosen(id)
      on conflict do nothing
      returning user_id`.execute(trx)
  await enrollInSeason(
    trx,
    draft.season_id,
    rows.map(row => row.user_id)
  )
  return rows.length
}

/**
 * The teams as a sentence begins with them, in the order given. Those that
 * do not exist come last, as one.
 */
async function teamNames(
  db: Kysely<Database>,
  teamIds: readonly string[]
): Promise<string> {
  const rows = await db
    .selectFrom('teams')
    .select(['id', 'name'])
    .where('id', 'in', teamIds)
    .execute()
  const names = new Map(rows.map(row => [row.id, row.name]))
  const known = teamIds.flatMap(id => names.get(id) ?? [])
  if (known.length === teamIds.length) return nameList(known)
  return known.length === 0
    ? 'A team that no longer exists'
    : nameList([...known, 'a team that no longer exists'])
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
    if (eligible.length !== teams.length) {
      const held = new Set(eligible.map(team => team.id))
      throw badRequest(
        `${await teamNames(
          trx,
          teams.filter(id => !held.has(id))
        )} cannot be drafted for. A team must play in a division of this season, and belong to this league or be managed by that division.`
      )
    }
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
  const definitions = new Map(
    base.metrics.flatMap(metric =>
      metric.sources.map(
        s =>
          [
            JSON.stringify([s.assessmentId, s.rating.id]),
            s.definitionKey ?? metric.id
          ] as const
      )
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
    const sourceDefinition = definitions.get(key)!
    const targetDefinition = definitions.get(target)!
    if (
      (raw.sourceDefinition !== undefined &&
        raw.sourceDefinition !== sourceDefinition) ||
      (raw.targetDefinition !== undefined &&
        raw.targetDefinition !== targetDefinition)
    )
      throw conflict(
        'An assessment definition changed. Review the current fields before saving the mapping.'
      )
    mapped.add(key)
    targets.add(target)
    mappings.push({
      assessmentId,
      ratingId,
      targetAssessmentId,
      targetRatingId,
      sourceDefinition,
      targetDefinition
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

function playerName(
  value: unknown
): ReturnType<typeof asPlayerSettingsName> & { birthDate?: string | null } {
  let name
  try {
    name = asPlayerSettingsName(value)
  } catch {
    throw badRequest('Enter a player name')
  }
  return isRecord(value) && value.birthDate !== undefined
    ? { ...name, birthDate: asRegistrationBirthDate(value.birthDate) }
    : name
}

async function removePlayer(
  trx: Transaction<Database>,
  draft: DraftRow,
  userId: unknown
): Promise<void> {
  if (typeof userId !== 'string') throw badRequest('Choose a player')
  await lockPlayerEdits(trx)
  const rows = representativeRows(
    await survivorsOf(trx, await poolIds(trx, draft.id))
  )
  const removing = [...rows]
    .filter(([, row]) => row === userId)
    .map(([id]) => id)
  if (removing.length === 0) return
  await trx
    .deleteFrom('draft_players')
    .where('draft_id', '=', draft.id)
    .where('user_id', 'in', removing)
    .execute()
  if (draft.mappings.length === 0) return
  const links = await trx
    .selectFrom('draft_player_sources')
    .select('assessment_id')
    .distinct()
    .where('draft_id', '=', draft.id)
    .execute()
  const sources = new Set(links.map(link => link.assessment_id))
  const mappings = draft.mappings.filter(
    m => sources.has(m.assessmentId) && sources.has(m.targetAssessmentId)
  )
  if (mappings.length !== draft.mappings.length)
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
): Promise<{
  version: number
  state: DraftState
  userId?: string
  added?: number
}> {
  return await atomic(db, async trx => {
    const draft = await adminSetup(trx, actor, leagueId, id, false)
    let receipt: { key: string; hash: string } | undefined
    let created: string | undefined
    let added: number | undefined
    const { matchUserId, createDistinct, registrationVersion } = data
    const hasChoice = matchUserId !== undefined || createDistinct !== undefined
    if (
      hasChoice &&
      (data.operationId == null ||
        (createDistinct !== undefined && createDistinct !== true) ||
        (matchUserId !== undefined &&
          (typeof matchUserId !== 'string' ||
            matchUserId.length === 0 ||
            createDistinct === true)))
    )
      throw badRequest(
        'Choose one matching player or create a distinct player with an operation key.'
      )
    if (
      registrationVersion !== undefined &&
      (typeof matchUserId !== 'string' ||
        !Number.isSafeInteger(registrationVersion) ||
        Number(registrationVersion) < 0)
    )
      throw badRequest('Supply a valid version for a selected registration.')
    if (data.operationId != null) {
      if (
        data.action !== 'addPlayer' ||
        data.userId != null ||
        typeof data.operationId !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,100}$/.test(data.operationId)
      )
        throw badRequest('Supply a creation key for this new player.')
      const key = JSON.stringify(['draft-player', id, data.operationId])
      const name = playerName(data.name)
      // Preserve receipts from clients that registered a player before match review.
      const reviewed = hasChoice
        ? { name, matchUserId, createDistinct, registrationVersion }
        : name
      const hash = createHash('sha256')
        .update(JSON.stringify(reviewed))
        .digest('hex')
      const held = await trx
        .selectFrom('creation_idempotency')
        .select(['body_hash', 'response'])
        .where('user_id', '=', actor.userId)
        .where('key', '=', key)
        .executeTakeFirst()
      if (held != null) {
        if (held.body_hash !== hash)
          throw conflict('This creation key belongs to another player name.')
        return {
          version: draft.version,
          state: draft.state,
          userId: (held.response as { userId: string }).userId
        }
      }
      receipt = { key, hash }
    }
    if (draft.state !== 'setup') throw conflict('Draft setup is complete')
    expectedVersion(data.version, draft.version)
    switch (data.action) {
      case 'teams':
        await saveTeams(trx, draft, data)
        break
      case 'pickOrder':
        await trx
          .updateTable('league_drafts')
          .set({ pick_order: draftPickOrder(data.pickOrder) })
          .where('id', '=', draft.id)
          .execute()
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
          await lockPlayerEdits(trx)
          const player = await trx
            .selectFrom('users')
            .select('id')
            .where('id', '=', userId)
            .where(eligiblePoolPlayer(leagueId))
            .forShare()
            .executeTakeFirst()
          if (player == null) throw notFound()
        } else {
          const name = playerName(data.name)
          await lockPlayerEdits(trx)
          await lockKeys(trx, ['assessment-enrollment:' + leagueId])
          const matches = await registrationMatches(trx, actor, leagueId, name)
          if (typeof matchUserId === 'string') {
            const selected = matches.find(row => row.userId === matchUserId)
            if (selected == null)
              throw conflict('Review the current matching players.', {
                matches
              })
            if (
              name.birthDate !== undefined ||
              registrationVersion !== undefined
            )
              expectedVersion(
                registrationVersion,
                selected.registrationVersion,
                { matches }
              )
            created = selected.userId
          } else {
            if (matches.length > 0 && createDistinct !== true)
              throw conflict(
                'Choose a matching player or create a distinct player.',
                { matches }
              )
            created = await createPlayerIdentity(trx, name, leagueId)
          }
          if (name.birthDate !== undefined)
            await savePlayerRegistration(trx, leagueId, created, name.birthDate)
          userId = created
        }
        await addToPool(trx, draft, sql`select ${userId}::text`)
        break
      }
      case 'addFromSeason': {
        const choice = seasonChoiceOf(data)
        await lockPlayerEdits(trx)
        await requireChosenInSeason(trx, draft.season_id, choice)
        added = await addToPool(
          trx,
          draft,
          chosenPeople(draft.season_id, { kind: 'draft', id }, choice)
        )
        break
      }
      case 'removePlayer':
        await removePlayer(trx, draft, data.userId)
        break
      default:
        throw badRequest('Unknown setup action')
    }
    if (receipt != null)
      await trx
        .insertInto('creation_idempotency')
        .values({
          user_id: actor.userId,
          key: receipt.key,
          body_hash: receipt.hash,
          response: JSON.stringify({ userId: created })
        })
        .execute()
    return {
      ...(await advanceDraft(trx, draft, 'setup')),
      ...(created != null && { userId: created }),
      ...(added != null && { added })
    }
  })
}
