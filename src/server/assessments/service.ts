import { randomUUID } from 'node:crypto'

import { type Kysely, sql, type Transaction } from 'kysely'

import {
  numericRating,
  type RatingDefinition,
  ratingOrigin,
  validateRubric,
  validReading
} from '../../common/assessmentRubric'
import { badRequest, conflict, forbidden, notFound } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import { lockPlayerEdits, onePerson } from '../admin/people'
import type { Actor } from '../auth/sessions'
import { lockKeys, lockKeysShared } from '../db/advisoryLocks'
import { anyOf } from '../db/anyOf'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { currentActor, requireGroupAdmin } from '../groups/rights'
import {
  chosenPeople,
  enrollInSeason,
  requireChosenInSeason,
  seasonChoiceOf
} from '../seasons/players'
import { leagueSeason } from '../seasons/seasons'
import {
  eligibleAssessor,
  eligibleAssessorOne,
  eligiblePoolPlayerOne,
  expectedVersion,
  lockedAssessment
} from './access'

function assessmentName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.trim().length > 180
  )
    throw badRequest('Enter an assessment name of up to 180 characters')
  return value.trim()
}

export function requestBody(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw badRequest('A JSON object is required')
  return value
}

function ratingsOf(
  value: unknown,
  assessmentId: string,
  previous: RatingDefinition[]
): RatingDefinition[] {
  if (!Array.isArray(value) || value.length > 26)
    throw badRequest('Use up to 26 ratings, A–Z')
  return value.map((raw: unknown) => {
    if (
      !isRecord(raw) ||
      typeof raw.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,90}$/.test(raw.id) ||
      typeof raw.letter !== 'string' ||
      typeof raw.name !== 'string' ||
      raw.name.length > 180 ||
      typeof raw.description !== 'string' ||
      raw.description.length > 4000 ||
      !['integer', 'decimal', 'text', 'formula'].includes(String(raw.type))
    )
      throw badRequest('Invalid rating definition')
    const prior = previous.find(row => row.id === raw.id)
    const type = raw.type as RatingDefinition['type']
    const row: RatingDefinition = {
      id: raw.id,
      origin: prior == null ? randomUUID() : ratingOrigin(assessmentId, prior),
      letter: raw.letter,
      name: raw.name.trim(),
      description: raw.description,
      type
    }
    if (numericRating(row)) {
      if (typeof raw.minimum !== 'number' || typeof raw.maximum !== 'number')
        throw badRequest('Numeric ratings need minimum and maximum bounds')
      row.minimum = raw.minimum
      row.maximum = raw.maximum
    }
    if (type === 'formula') {
      if (typeof raw.formula !== 'string') throw badRequest('Enter a formula')
      row.formula = raw.formula
    }
    return row
  })
}

function checkRubric(
  ratings: RatingDefinition[],
  previous: RatingDefinition[],
  requireNumeric: boolean
): void {
  const problems = validateRubric(ratings, { previous, requireNumeric })
  if (problems.length > 0) throw badRequest(problems[0].message, { problems })
}

export async function createAssessment(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  data: Record<string, unknown>
): Promise<{ id: string }> {
  const name = assessmentName(data.name)
  const { id, seasonId } = data
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,90}$/.test(id))
    throw badRequest('A stable assessment ID is required')
  if (typeof seasonId !== 'string' || seasonId === '')
    throw badRequest('Choose a season for the assessment')
  const copy = data.copyFrom
  if (copy != null && typeof copy !== 'string')
    throw badRequest('Choose a source assessment')
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    await leagueSeason(trx, leagueId, seasonId)
    await lockKeys(trx, [`assessment-create:${id}`])
    const existing = await trx
      .selectFrom('league_assessments')
      .select(['league_id', 'season_id', 'name'])
      .where('id', '=', id)
      .executeTakeFirst()
    if (existing != null) {
      if (
        existing.league_id !== leagueId ||
        existing.season_id !== seasonId ||
        existing.name !== name
      )
        throw conflict('Assessment ID is already in use')
      return { id }
    }
    const source =
      copy == null ? null : await lockedAssessment(trx, leagueId, copy, false)
    await trx
      .insertInto('league_assessments')
      .values({
        id,
        league_id: leagueId,
        season_id: seasonId,
        name,
        rubric: JSON.stringify(
          source == null
            ? []
            : ratingsOf(source.rubric, source.id, source.rubric)
        )
      })
      .execute()
    if (source != null) {
      await trx
        .insertInto('assessment_assessors')
        .columns(['assessment_id', 'user_id'])
        .expression(
          trx
            .selectFrom('assessment_assessors as s')
            .innerJoin('users', 'users.id', 's.user_id')
            .select([sql<string>`${id}::text`.as('assessment_id'), 's.user_id'])
            .where('assessment_id', '=', source.id)
            .where(eligibleAssessor(leagueId))
        )
        .execute()
    }
    return { id }
  })
}

type AssessmentRow = Awaited<ReturnType<typeof lockedAssessment>>
type AdminChange = (
  trx: Transaction<Database>,
  a: AssessmentRow
) => Promise<void>
/**
 * `addsPlayers` holds off account merges from before the assessment's row is
 * locked, in the order every roster writer takes the two (`lockPlayerEdits`).
 */
async function adminChange(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  version: unknown,
  edit: AdminChange,
  addsPlayers = false
): Promise<{ version: number }> {
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    if (addsPlayers) await lockPlayerEdits(trx)
    const a = await lockedAssessment(trx, leagueId, id)
    expectedVersion(version, a.version)
    await edit(trx, a)
    const next = a.version + 1
    await trx
      .updateTable('league_assessments')
      .set({ version: next })
      .where('id', '=', id)
      .execute()
    return { version: next }
  })
}

export async function updateAssessment(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  data: Record<string, unknown>
): Promise<{ version: number }> {
  return await adminChange(
    db,
    actor,
    leagueId,
    id,
    data.version,
    async (trx, a) => {
      const change = trx.updateTable('league_assessments').where('id', '=', id)
      if (data.name != null && data.state == null) {
        await change.set({ name: assessmentName(data.name) }).execute()
      } else if (data.state === 'open' && a.state === 'setup') {
        checkRubric(a.rubric, [], true)
        await change.set({ state: 'open' }).execute()
      } else if (data.state === 'closed' && a.state === 'open') {
        await change
          .set({
            state: 'closed',
            closed_by: actor.userId,
            closed_at: new Date()
          })
          .execute()
      } else
        throw conflict(
          'This assessment cannot make that change in its current state'
        )
    }
  )
}

export async function saveRubric(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  data: Record<string, unknown>
): Promise<{ version: number }> {
  return await adminChange(
    db,
    actor,
    leagueId,
    id,
    data.version,
    async (trx, a) => {
      if (a.state !== 'setup')
        throw conflict(
          'This assessment has started, so its ratings are locked. Duplicate the setup to revise them.'
        )
      const rows = ratingsOf(data.ratings, a.id, a.rubric)
      checkRubric(rows, a.rubric, false)
      await trx
        .updateTable('league_assessments')
        .set({ rubric: JSON.stringify(rows) })
        .where('id', '=', id)
        .execute()
    }
  )
}

export function tryoutNumber(value: unknown): number | null {
  if (value === null) return null
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 2147483647
  )
    throw badRequest('Enter a nonnegative whole tryout number')
  return value
}

/** Called after locking the assessment, shared with reviewed bulk enrollment. */
export async function savePoolPlayer(
  trx: Transaction<Database>,
  assessmentId: string,
  userId: string,
  number: number | null
): Promise<void> {
  if (
    number != null &&
    (await trx
      .selectFrom('assessment_players')
      .select('user_id')
      .where('assessment_id', '=', assessmentId)
      .where('number', '=', number)
      .where('user_id', '!=', userId)
      .executeTakeFirst()) != null
  )
    throw conflict('This tryout number is already assigned')
  await trx
    .insertInto('assessment_players')
    .values({ assessment_id: assessmentId, user_id: userId, number })
    .onConflict(oc =>
      oc.columns(['assessment_id', 'user_id']).doUpdateSet({ number })
    )
    .execute()
}

export async function changeParticipant(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  kind: 'players' | 'assessors',
  userId: string,
  remove: boolean,
  data: Record<string, unknown>
): Promise<{ version: number }> {
  // Only a player's removal may discard what was recorded for the player,
  // and only when the caller says so.
  const discard = data.discardEntries
  if (discard !== undefined && typeof discard !== 'boolean')
    throw badRequest('discardEntries must be true or false')
  if (discard === true && (kind !== 'players' || !remove))
    throw badRequest('Only a removed player’s entries can be discarded')
  const addsPlayers = kind === 'players' && !remove
  const change: AdminChange = async (trx, a) => {
    const table =
      kind === 'players' ? 'assessment_players' : 'assessment_assessors'
    if (remove) {
      const key = kind === 'players' ? 'player_id' : 'assessor_id'
      if (discard === true)
        await trx
          .deleteFrom('assessment_entries')
          .where('assessment_id', '=', id)
          .where(key, '=', userId)
          .execute()
      else if (
        (await trx
          .selectFrom('assessment_entries')
          .select('rating_id')
          .where('assessment_id', '=', id)
          .where(key, '=', userId)
          .executeTakeFirst()) != null
      )
        throw conflict('This participant has saved entries')
      await trx
        .deleteFrom('assessment_inclusions')
        .where('assessment_id', '=', id)
        .where(key, '=', userId)
        .execute()
      await trx
        .deleteFrom(table)
        .where('assessment_id', '=', id)
        .where('user_id', '=', userId)
        .execute()
      return
    }
    const player = kind === 'players' ? await onePerson(trx, userId) : undefined
    const user = await trx
      .selectFrom('users')
      .select('id')
      .where('id', '=', player?.userId ?? userId)
      .where(
        kind === 'players'
          ? eligiblePoolPlayerOne(leagueId)
          : eligibleAssessorOne(leagueId)
      )
      .executeTakeFirst()
    // Only a new participant must be eligible: a player already on the
    // assessment whose account has since closed keeps a tryout-number edit.
    if (
      user == null &&
      (player == null ||
        (await trx
          .selectFrom('assessment_players')
          .select('user_id')
          .where('assessment_id', '=', id)
          .where('user_id', '=', userId)
          .executeTakeFirst()) == null)
    )
      throw badRequest('Choose an eligible participant')
    if (player != null) {
      const number = tryoutNumber(data.number)
      let participantId = player.userId
      const existing = await trx
        .selectFrom('assessment_players')
        .select(['user_id', 'number'])
        .where('assessment_id', '=', id)
        .where('user_id', '=', anyOf(player.userIds))
        .execute()
      if (existing.some(p => p.user_id === userId)) {
        // An explicit edit of the original participant keeps its readings.
        participantId = userId
      } else if (existing.length > 0) {
        if (number != null && !existing.some(p => p.number === number))
          throw conflict('This player already has a different tryout number')
        return
      }
      await savePoolPlayer(trx, id, participantId, number)
      // Whoever joins an assessment joins its season; a new number for one
      // already in it puts nobody back in a season they were taken out of.
      if (existing.length === 0)
        await enrollInSeason(trx, a.season_id, [participantId])
    } else {
      await trx
        .insertInto('assessment_assessors')
        .values({ assessment_id: id, user_id: userId })
        .onConflict(oc => oc.columns(['assessment_id', 'user_id']).doNothing())
        .execute()
    }
  }
  return await adminChange(
    db,
    actor,
    leagueId,
    id,
    data.version,
    change,
    addsPlayers
  )
}

/**
 * Puts players of the assessment's season in it, none with a number: those
 * chosen, or everybody it does not hold yet but those left out
 * (`seasonChoiceOf`). Each is also added straight to the season, so they stay
 * in it if they leave their team. Says how many joined.
 */
export async function addFromSeason(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  data: Record<string, unknown>
): Promise<{ version: number; added: number }> {
  const choice = seasonChoiceOf(data)
  let added = 0
  const changed = await adminChange(
    db,
    actor,
    leagueId,
    id,
    data.version,
    async (trx, a) => {
      await requireChosenInSeason(trx, a.season_id, choice)
      const offer = { kind: 'assessment' as const, id }
      const { rows } = await sql<{ user_id: string }>`
        insert into assessment_players (assessment_id, user_id)
          select ${id}, chosen.id
            from (${chosenPeople(a.season_id, offer, choice)}) chosen
          returning user_id`.execute(trx)
      added = rows.length
      await enrollInSeason(
        trx,
        a.season_id,
        rows.map(row => row.user_id)
      )
    },
    true
  )
  return { ...changed, added }
}

/**
 * Gives each unnumbered player the lowest free tryout number, in last-name,
 * first-name, id order, and says how many it numbered.
 */
export async function autoNumber(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  version: unknown
): Promise<{ version: number; numbered: number }> {
  let numbered = 0
  const changed = await adminChange(
    db,
    actor,
    leagueId,
    id,
    version,
    async trx => {
      numbered = 0
      const players = await trx
        .selectFrom('assessment_players as p')
        .innerJoin('users', 'users.id', 'p.user_id')
        .select(['p.user_id', 'p.number'])
        .where('p.assessment_id', '=', id)
        .orderBy('users.last_name')
        .orderBy('users.first_name')
        .orderBy('p.user_id')
        .execute()
      const taken = new Set(players.map(p => p.number))
      let next = 1
      const ids: string[] = []
      const numbers: number[] = []
      for (const p of players) {
        if (p.number != null) continue
        while (taken.has(next)) next++
        ids.push(p.user_id)
        numbers.push(next++)
      }
      numbered = ids.length
      if (numbered === 0) return
      // One write however many there are: a whole season can be unnumbered.
      await sql`
        update assessment_players p set number = given.number
          from unnest(${ids}::text[], ${numbers}::integer[])
            as given(user_id, number)
          where p.assessment_id = ${id} and p.user_id = given.user_id`.execute(
        trx
      )
    }
  )
  return { ...changed, numbered }
}

async function requirePlayer(
  trx: Transaction<Database>,
  id: string,
  playerId: string
): Promise<void> {
  if (
    (await trx
      .selectFrom('assessment_players')
      .select('user_id')
      .where('assessment_id', '=', id)
      .where('user_id', '=', playerId)
      .executeTakeFirst()) == null
  )
    throw notFound()
}

export async function saveEntry(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  playerId: string,
  ratingId: string,
  data: Record<string, unknown>
): Promise<{ version: number }> {
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await currentActor(trx, actor)
    if (
      data.expectedAssessorId !== undefined &&
      data.expectedAssessorId !== actor.userId
    )
      throw forbidden('Sign in as the original assessor to save this edit')
    const a = await lockedAssessment(trx, leagueId, id, 'authorize-entry')
    const mine = await trx
      .selectFrom('assessment_assessors as s')
      .innerJoin('users', 'users.id', 's.user_id')
      .select('s.user_id')
      .where('s.assessment_id', '=', id)
      .where('s.user_id', '=', actor.userId)
      .where(eligibleAssessorOne(leagueId))
      .executeTakeFirst()
    if (mine == null)
      throw forbidden('Only an assigned assessor may enter their own ratings')
    if (a.state === 'closed')
      throw conflict('This assessment is permanently closed')
    if (a.state === 'setup')
      throw conflict('Open the assessment before entering ratings')
    await requirePlayer(trx, id, playerId)
    const row = a.rubric.find(r => r.id === ratingId)
    if (row == null || row.type === 'formula')
      throw badRequest('Choose an editable rating')
    const note = row.type === 'text'
    const value = note && data.value === '' ? null : data.value
    const key = {
      assessment_id: id,
      player_id: playerId,
      assessor_id: actor.userId,
      rating_id: ratingId
    }
    const existing = await trx
      .selectFrom('assessment_entries')
      .selectAll()
      .where('assessment_id', '=', id)
      .where('player_id', '=', playerId)
      .where('assessor_id', '=', actor.userId)
      .where('rating_id', '=', ratingId)
      .executeTakeFirst()
    const actual = existing?.version ?? 0
    if (
      note
        ? value !== null && (typeof value !== 'string' || value.length > 32000)
        : (value !== null && typeof value !== 'number') ||
          !validReading(row, value)
    )
      throw badRequest('This entry is outside the rating’s allowed values')
    if (
      existing != null &&
      data.version === actual - 1 &&
      value === (note ? existing.note : existing.reading)
    )
      return { version: actual }
    expectedVersion(data.version, actual, {
      reason: 'entryVersion',
      version: actual,
      value: (note ? existing?.note : existing?.reading) ?? null
    })
    if (existing == null && value === null) return { version: actual }
    const changed = {
      reading: note ? null : (value as number | null),
      note: note ? (value as string | null) : null,
      version: actual + 1
    }
    await trx
      .insertInto('assessment_entries')
      .values({ ...key, ...changed })
      .onConflict(oc =>
        oc
          .columns(['assessment_id', 'player_id', 'assessor_id', 'rating_id'])
          .doUpdateSet(changed)
      )
      .execute()
    if (a.first_entry_at == null)
      await trx
        .updateTable('league_assessments')
        .set({ first_entry_at: new Date() })
        .where('id', '=', id)
        .execute()
    await trx
      .updateTable('assessment_assessors')
      .set({
        started: true,
        last_player_id: playerId,
        ...(note ? {} : { last_rating_id: ratingId })
      })
      .where('assessment_id', '=', id)
      .where('user_id', '=', actor.userId)
      .execute()
    return { version: changed.version }
  })
}

export async function saveInclusion(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  playerId: string,
  assessorId: string,
  data: Record<string, unknown>
): Promise<{ version: number }> {
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    const a = await lockedAssessment(trx, leagueId, id)
    if (a.state === 'setup')
      throw conflict('Open the assessment before changing inclusion')
    const included = data.included
    if (typeof included !== 'boolean')
      throw badRequest('Choose whether to include this rating')
    await requirePlayer(trx, id, playerId)
    if (
      (await trx
        .selectFrom('assessment_assessors')
        .select('user_id')
        .where('assessment_id', '=', id)
        .where('user_id', '=', assessorId)
        .executeTakeFirst()) == null
    )
      throw notFound()
    const existing = await trx
      .selectFrom('assessment_inclusions')
      .selectAll()
      .where('assessment_id', '=', id)
      .where('player_id', '=', playerId)
      .where('assessor_id', '=', assessorId)
      .executeTakeFirst()
    const actual = existing?.version ?? 0
    if (
      existing != null &&
      data.version === actual - 1 &&
      included === existing.included
    )
      return { version: actual }
    expectedVersion(data.version, actual)
    const update = { included, version: actual + 1 }
    await trx
      .insertInto('assessment_inclusions')
      .values({
        assessment_id: id,
        player_id: playerId,
        assessor_id: assessorId,
        ...update
      })
      .onConflict(oc =>
        oc
          .columns(['assessment_id', 'player_id', 'assessor_id'])
          .doUpdateSet(update)
      )
      .execute()
    return { version: update.version }
  })
}
