import { createHash } from 'node:crypto'

import { type Kysely, sql, type Transaction } from 'kysely'

import {
  enrollmentDecisions,
  type EnrollmentReview,
  type RegistrationRow,
  registrationRows
} from '../../common/assessmentEnrollment'
import { badRequest, conflict } from '../../common/errors'
import { shortParts } from '../../common/names'
import { lockPlayerEdits } from '../admin/people'
import type { Actor } from '../auth/sessions'
import { lockKeys, lockKeysShared } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { answerOnce, type IdempotentCall } from '../db/syncIdempotency'
import { requireGroupAdmin } from '../groups/rights'
import { adminReadsInFull, enrollInSeason } from '../seasons/players'
import { createPlayerIdentity } from '../teams/addPlayers'
import { shortNamesOf } from '../users/nameBook'
import { readerOf } from '../users/readerNames'
import { survivorsOf } from '../users/survivors'
import { eligiblePoolPlayer, lockedAssessment } from './access'
import { matchHistories } from './candidates'
import {
  readPlayerRegistrations,
  savePlayerRegistrations
} from './playerRegistrations'
import { savePoolPlayer } from './service'

const digest = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

const unionOf = (found: Array<{ ids: string[] }>): string[] => [
  ...new Set(found.flatMap(f => f.ids))
]

/** The key covers matches and number ownership, so an unrelated enrollment can proceed between preview and commit. */
async function reviewRows(
  trx: Transaction<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  rows: RegistrationRow[]
): Promise<EnrollmentReview[]> {
  const eligible = eligiblePoolPlayer(leagueId)
  const assigned = await trx
    .selectFrom('assessment_players')
    .select(['user_id', 'number'])
    .where('assessment_id', '=', id)
    .orderBy('user_id')
    .execute()
  // Readings stay on their original participants after a merge. For a new
  // registration, each of their tryout numbers belongs to the current person.
  const survivors = await survivorsOf(
    trx,
    assigned.map(p => p.user_id)
  )
  const enrolled = new Map<string, number | null>()
  const owners = new Map<number, string>()
  for (const participant of assigned) {
    const person = survivors.get(participant.user_id)!
    if (!enrolled.has(person) || participant.user_id === person)
      enrolled.set(person, participant.number)
    if (participant.number != null) owners.set(participant.number, person)
  }
  const numbers = new Map<number, number>()
  for (const row of rows)
    if (row.number != null)
      numbers.set(row.number, (numbers.get(row.number) ?? 0) + 1)
  // Each row's matches first; their names, histories and registrations are
  // then read once for the whole call, not once per row, while the assessment
  // stays locked.
  const eligiblePeople = trx
    .selectFrom('users')
    .select([
      'id',
      'first_name as firstName',
      'last_name as lastName',
      'display_name as displayName'
    ])
    .where(eligible)
  type Person = Awaited<ReturnType<typeof eligiblePeople.execute>>[number]
  // Every chosen candidate in one read, so the league's association set is
  // built once per call rather than once per row.
  const candidateIds = [...new Set(rows.flatMap(row => row.candidateId ?? []))]
  const candidates = new Map<string, Person>()
  if (candidateIds.length > 0)
    for (const person of await eligiblePeople
      .where('users.id', 'in', candidateIds)
      .execute())
      candidates.set(person.id, person)
  const tooManyOn = (row: RegistrationRow): Error =>
    badRequest(
      'Too many matches on row ' +
        row.rowKey +
        '. Enter both names or select a specific identity in player search.'
    )
  // A row that fails before its names are read stops the review there, but
  // only after every earlier row has passed its own checks, as row by row.
  const searched: Array<{ row: RegistrationRow; people: Person[] }> = []
  let failure: Error | undefined
  for (const row of rows) {
    if (row.candidateId != null) {
      const person = candidates.get(row.candidateId)
      if (person == null) {
        failure = badRequest(
          'Choose an eligible candidate on row ' + row.rowKey
        )
        break
      }
      searched.push({ row, people: [person] })
      continue
    }
    const partial = row.firstName === '' || row.lastName === ''
    const budget = partial ? 500 : 50
    let query = eligiblePeople
    if (partial) {
      // The scan and its size limit may use only the public initial. A limit
      // applied to a stored surname would disclose a popular hidden surname.
      const column =
        row.firstName === '' ? 'users.last_name' : 'users.first_name'
      query = query.where(
        sql<boolean>`lower(left(trim(${sql.ref(column)}), 1)) = lower(left(${row.firstName === '' ? row.lastName : row.firstName}, 1))`
      )
    } else {
      // Exact first and last together are the known-name exception.
      query = query
        .where(
          sql<boolean>`lower(trim(users.first_name)) = lower(${row.firstName})`
        )
        .where(
          sql<boolean>`lower(trim(users.last_name)) = lower(${row.lastName})`
        )
    }
    const people = await query
      .orderBy('users.id')
      .limit(budget + 1)
      .execute()
    if (people.length > budget) {
      failure = tooManyOn(row)
      break
    }
    searched.push({ row, people })
  }
  const names = await shortNamesOf(
    trx,
    searched.flatMap(s => s.people.map(p => p.id)),
    { reader: readerOf(actor), readsFull: adminReadsInFull }
  )
  const found: Array<{ row: RegistrationRow; ids: string[] }> = []
  for (const { row, people } of searched) {
    const partial =
      row.candidateId == null && (row.firstName === '' || row.lastName === '')
    const ids = people
      .filter(person => {
        if (!partial) return true
        const shown = shortParts(person, names.get(person.id) ?? '')
        return row.firstName === ''
          ? shown.last.toLowerCase() === row.lastName.toLowerCase()
          : shown.first.toLowerCase() === row.firstName.toLowerCase()
      })
      .map(p => p.id)
    if (ids.length > 50) throw tooManyOn(row)
    found.push({ row, ids })
  }
  if (failure != null) throw failure
  // A row's history is shown only where it has more than one match.
  const allHistories = await matchHistories(
    trx,
    leagueId,
    unionOf(found.filter(f => f.ids.length > 1))
  )
  const registrations = await readPlayerRegistrations(
    trx,
    leagueId,
    unionOf(found.filter(f => f.row.birthDate !== undefined))
  )
  const result: EnrollmentReview[] = []
  for (const { row, ids } of found) {
    const owner = row.number == null ? null : (owners.get(row.number) ?? null)
    const histories =
      ids.length < 2 ? new Map<string, string[]>() : allHistories
    const matches = ids.map(userId => ({
      ...(histories.has(userId) && { sources: histories.get(userId) }),
      userId,
      name: names.get(userId) ?? '',
      enrolled: enrolled.has(userId),
      number: owner === userId ? row.number : (enrolled.get(userId) ?? null)
    }))
    // Do not include names in tokens. The UI and a Tess read display names using their own privacy policy.
    // The legacy token remains valid for requests that leave the private registration alone.
    const dateContext: unknown[] = []
    if (row.birthDate !== undefined) {
      dateContext.push(
        row.birthDate,
        ids.map(id => registrations.get(id)!.version)
      )
    }
    const review = digest([
      actor.userId,
      leagueId,
      id,
      row.rowKey,
      row.firstName,
      row.lastName,
      row.number,
      row.candidateId ?? null,
      matches.map(m => [m.userId, m.enrolled, m.number]),
      owner,
      ...dateContext
    ])
    const duplicateName = rows.some(
      other =>
        other.rowKey !== row.rowKey &&
        other.firstName.toLowerCase() === row.firstName.toLowerCase() &&
        other.lastName.toLowerCase() === row.lastName.toLowerCase()
    )
    result.push({
      ...row,
      review,
      matches,
      duplicateName,
      numberInUse: owner != null && !ids.includes(owner),
      duplicateNumber: row.number != null && (numbers.get(row.number) ?? 0) > 1
    })
  }
  return result
}

export async function previewEnrollment(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  raw: unknown
): Promise<{ rows: EnrollmentReview[] }> {
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    await lockPlayerEdits(trx)
    await lockedAssessment(trx, leagueId, id, false)
    return {
      rows: await reviewRows(trx, actor, leagueId, id, registrationRows(raw))
    }
  })
}

export async function commitEnrollment(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  body: Record<string, unknown>
): Promise<unknown> {
  if (typeof body.key !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(body.key))
    throw badRequest('Give this enrollment a unique retry key')
  const decisions = enrollmentDecisions(body.rows)
  if (actor.viaTess === true && decisions.length !== 1)
    throw badRequest('Each Tess enrollment proposal must review one player')
  const path = `/leagues/${leagueId}/assessments/${id}/enrollment/commit`
  const call: IdempotentCall = {
    userId: actor.userId,
    key: 'assessment-enrollment:' + body.key,
    method: 'POST',
    path,
    hash: digest([path, decisions])
  }
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    await lockPlayerEdits(trx)
    // Serialize newly created identities across assessments of this league and re-check their eligibility.
    await lockKeys(trx, ['assessment-enrollment:' + leagueId])
    const answer = await answerOnce(trx, call, {
      rebuild: async () => {
        throw conflict('Review this enrollment again')
      },
      write: async claim => {
        const assessment = await lockedAssessment(trx, leagueId, id)
        const reviewed = await reviewRows(trx, actor, leagueId, id, decisions)
        const used = new Set<string>()
        const createdNames = new Set<string>()
        const dated: Array<{ userId: string; birthDate: string | null }> = []
        const output: Array<{
          rowKey: string
          userId: string | null
          outcome: 'skipped' | 'already' | 'added' | 'created'
        }> = []
        for (const [i, decision] of decisions.entries()) {
          const row = reviewed[i]
          if (decision.action === 'skip') {
            output.push({
              rowKey: row.rowKey,
              userId: null,
              outcome: 'skipped'
            })
            continue
          }
          if (row.review !== decision.review)
            throw conflict(
              'Matches changed for row ' + row.rowKey + '. Review it again.'
            )
          if (row.numberInUse)
            throw conflict('Tryout number in use on row ' + row.rowKey)
          const match = row.matches.find(m => m.userId === decision.userId)
          if (decision.action === 'match' && match == null)
            throw badRequest('Select a reviewed identity on row ' + row.rowKey)
          if (decision.action === 'create' && decision.candidateId != null)
            throw badRequest('Create by name or choose the existing candidate')
          if (
            match?.enrolled === true &&
            row.number != null &&
            row.number !== match.number
          )
            throw conflict('This player already has a different tryout number')
          if (decision.action === 'create') {
            const identity = JSON.stringify([
              row.firstName.toLowerCase(),
              row.lastName.toLowerCase()
            ])
            if (createdNames.has(identity))
              throw conflict(
                'Resolve repeated registrations before creating another player'
              )
            createdNames.add(identity)
          }
          const userId =
            match?.userId ??
            (await createPlayerIdentity(trx, decision, leagueId))
          if (used.has(userId))
            throw conflict('The same player was selected twice')
          used.add(userId)
          if (match?.enrolled !== true)
            await savePoolPlayer(trx, id, userId, row.number)
          if (row.birthDate !== undefined)
            dated.push({ userId, birthDate: row.birthDate })
          output.push({
            rowKey: row.rowKey,
            userId,
            outcome:
              match?.enrolled === true
                ? 'already'
                : match == null
                  ? 'created'
                  : 'added'
          })
        }
        // Whoever joins an assessment joins its season.
        await enrollInSeason(
          trx,
          assessment.season_id,
          output.flatMap(({ userId, outcome }) =>
            userId != null && (outcome === 'added' || outcome === 'created')
              ? [userId]
              : []
          )
        )
        // Every row's registration in one read and one write, not per row.
        await savePlayerRegistrations(trx, leagueId, dated)
        const changed = output.some(
          row => row.outcome === 'added' || row.outcome === 'created'
        )
        const version = assessment.version + Number(changed)
        if (changed)
          await trx
            .updateTable('league_assessments')
            .set({ version })
            .where('id', '=', id)
            .execute()
        const reply = { status: 200, body: { version, rows: output } }
        await claim?.(trx, { answer: reply })
        return reply
      }
    })
    return answer.body
  })
}
