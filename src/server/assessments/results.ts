import { createHash } from 'node:crypto'

import { type Kysely, type Selectable, sql, type Transaction } from 'kysely'

import {
  makePlayerRater,
  numericRating,
  type RatingDefinition
} from '../../common/assessmentRubric'
import { badRequest, notFound } from '../../common/errors'
import type {
  AssessmentDetail,
  AssessmentList,
  AssessmentPlayer,
  AssessmentResult,
  AssessmentResults,
  AssessmentState,
  AssessmentSummary,
  AssessorObservation,
  CombinedReading
} from '../../common/leagueAssessments'
import { shortParts } from '../../common/names'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { sentToken, stands } from '../drafts/boardToken'
import { adminReadsInFull } from '../seasons/players'
import { leagueSeason } from '../seasons/seasons'
import { shortNamesOf } from '../users/nameBook'
import { isSpoken, readerOf } from '../users/readerNames'
import {
  eligibleAssessorOne,
  lockedAssessment,
  seasonAssessmentAccess
} from './access'

type AssessmentRow = Selectable<Database['league_assessments']>
type EntryRow = Selectable<Database['assessment_entries']>
type InclusionRow = Selectable<Database['assessment_inclusions']>

/** A rubric saved before ratings locked at the start may carry a retired review flag. */
function storedRating(
  row: RatingDefinition & { requiresReviewedDefinition?: unknown }
): RatingDefinition {
  const rating = { ...row }
  delete rating.requiresReviewedDefinition
  return rating
}

function summary(
  a: AssessmentRow,
  seasonName: string,
  playerCount: number,
  assessorCount: number,
  closedBy: string | null
): AssessmentSummary {
  return {
    id: a.id,
    leagueId: a.league_id,
    season: { id: a.season_id, name: seasonName },
    name: a.name,
    state: a.state,
    version: a.version,
    createdAt: a.created_at.toISOString(),
    closedAt: a.closed_at?.toISOString() ?? null,
    closedBy,
    playerCount,
    assessorCount
  }
}

/**
 * The league's assessments the actor may see, all of them for its
 * administrators and their own for an assessor, newest first; with `states`,
 * only those in one of them, and with `seasonId` only that season's, which
 * the answer then names. Each
 * says whether the actor is one of its assessors and may still rate
 * (`assigned`, the detail's rule): one eligibility read for the list and one
 * correlated `exists` per row, never a read per assessment.
 */
export async function listAssessments(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  states?: readonly AssessmentState[],
  seasonId?: string
): Promise<AssessmentList> {
  const access = await seasonAssessmentAccess(db, actor, { leagueId, seasonId })
  if (!access.view) throw notFound()
  const season =
    seasonId == null ? undefined : await leagueSeason(db, leagueId, seasonId)
  const eligible =
    (await db
      .selectFrom('users')
      .select('id')
      .where('id', '=', actor.userId)
      .where(eligibleAssessorOne(leagueId))
      .executeTakeFirst()) != null
  const records = await db
    .selectFrom('league_assessments as a')
    .innerJoin('seasons', 'seasons.id', 'a.season_id')
    .leftJoin('users as closer', 'closer.id', 'a.closed_by')
    .selectAll('a')
    .select(eb => [
      eb
        .selectFrom('assessment_players as p')
        .select(b => b.fn.countAll<number>().as('n'))
        .whereRef('p.assessment_id', '=', 'a.id')
        .as('playerCount'),
      eb
        .selectFrom('assessment_assessors as s')
        .select(b => b.fn.countAll<number>().as('n'))
        .whereRef('s.assessment_id', '=', 'a.id')
        .as('assessorCount'),
      eb
        .exists(
          eb
            .selectFrom('assessment_assessors as m')
            .select('m.user_id')
            .whereRef('m.assessment_id', '=', 'a.id')
            .where('m.user_id', '=', actor.userId)
        )
        .as('mine'),
      'closer.display_name as closedBy',
      'seasons.name as seasonName'
    ])
    .where('a.league_id', '=', leagueId)
    .$if(!access.admin, query =>
      query.where(eb =>
        eb.exists(
          eb
            .selectFrom('assessment_assessors as own')
            .select('own.user_id')
            .whereRef('own.assessment_id', '=', 'a.id')
            .where('own.user_id', '=', actor.userId)
        )
      )
    )
    .$if(seasonId != null, query => query.where('a.season_id', '=', seasonId!))
    .$if(states != null && states.length > 0, query =>
      query.where('a.state', 'in', states ?? [])
    )
    .orderBy('a.created_at', 'desc')
    .orderBy('a.id')
    .execute()
  const safeNames = isSpoken()
    ? await shortNamesOf(
        db,
        records.flatMap(a => (a.closed_by == null ? [] : [a.closed_by]))
      )
    : undefined
  return {
    canAdmin: access.admin,
    ...(season == null ? {} : { season }),
    assessments: records.map(a => ({
      ...summary(
        a,
        a.seasonName,
        Number(a.playerCount),
        Number(a.assessorCount),
        a.closed_by == null ? null : (safeNames?.get(a.closed_by) ?? a.closedBy)
      ),
      assigned: eligible && a.mine === true
    }))
  }
}

async function detail(
  trx: Transaction<Database>,
  actor: Actor,
  a: AssessmentRow,
  admin: boolean,
  playerIds?: readonly string[],
  /** A draft source counts only the players it was authorized to read. */
  countWholeRoster = true
): Promise<AssessmentDetail> {
  const players = await trx
    .selectFrom('assessment_players as p')
    .innerJoin('users', 'users.id', 'p.user_id')
    .select([
      'p.user_id as userId',
      'p.number',
      'users.first_name as firstName',
      'users.last_name as lastName',
      'users.display_name as displayName'
    ])
    .where('assessment_id', '=', a.id)
    .$if(playerIds != null, query =>
      query.where('p.user_id', 'in', playerIds ?? [])
    )
    .orderBy('number')
    .orderBy('p.user_id')
    .execute()
  const names = await shortNamesOf(
    trx,
    players.map(p => p.userId),
    {
      reader: readerOf(actor),
      ...(admin && { readsFull: adminReadsInFull })
    }
  )
  const playersShown: AssessmentPlayer[] = players.map(p => {
    const name = names.get(p.userId) ?? ''
    const parts = shortParts({ ...p, id: p.userId }, name)
    return {
      userId: p.userId,
      number: p.number,
      name,
      firstName: parts.first,
      lastName: parts.last
    }
  })
  const assessors = await trx
    .selectFrom('assessment_assessors as s')
    .innerJoin('users', 'users.id', 's.user_id')
    .select([
      's.user_id as userId',
      'users.display_name as name',
      's.last_player_id',
      's.last_rating_id',
      's.started'
    ])
    .where('s.assessment_id', '=', a.id)
    .orderBy('users.display_name')
    .orderBy('s.user_id')
    .execute()
  const protectedNames = isSpoken()
    ? await shortNamesOf(
        trx,
        assessors.map(s => s.userId)
      )
    : undefined
  const mine = assessors.find(s => s.userId === actor.userId)
  const assigned =
    mine != null &&
    (await trx
      .selectFrom('users')
      .select('id')
      .where('id', '=', actor.userId)
      .where(eligibleAssessorOne(a.league_id))
      .executeTakeFirst()) != null
  // Only the assessor's overview needs this count. A draft source is restricted
  // to imported players and never exposes assessment-wide progress.
  const progress =
    assigned && playerIds == null
      ? await trx
          .selectFrom('assessment_entries')
          .select(eb => eb.fn.count<number>('player_id').distinct().as('rated'))
          .where('assessment_id', '=', a.id)
          .where('assessor_id', '=', actor.userId)
          .where('reading', 'is not', null)
          .executeTakeFirstOrThrow()
      : undefined
  // A narrowed answer for one who may view the assessment still reports its
  // whole roster size; only then is it counted apart from the players read.
  const playerCount =
    playerIds == null || !countWholeRoster
      ? players.length
      : Number(
          (
            await trx
              .selectFrom('assessment_players as p')
              .innerJoin('users', 'users.id', 'p.user_id')
              .select(eb => eb.fn.countAll<number>().as('n'))
              .where('assessment_id', '=', a.id)
              .executeTakeFirstOrThrow()
          ).n
        )
  const season = await trx
    .selectFrom('seasons')
    .select('name')
    .where('id', '=', a.season_id)
    .executeTakeFirstOrThrow()
  const closer =
    a.closed_by == null
      ? null
      : await trx
          .selectFrom('users')
          .select('display_name')
          .where('id', '=', a.closed_by)
          .executeTakeFirst()
  return {
    ...summary(
      a,
      season.name,
      playerCount,
      assessors.length,
      isSpoken() && a.closed_by != null
        ? ((await shortNamesOf(trx, [a.closed_by])).get(a.closed_by) ?? null)
        : (closer?.display_name ?? null)
    ),
    rubric: a.rubric.map(storedRating),
    rubricLocked: a.state !== 'setup',
    canAdmin: admin,
    assigned,
    ...(progress == null ? {} : { myRatedPlayerCount: Number(progress.rated) }),
    started: assigned && mine.started,
    lastPlayerId:
      assigned &&
      (playerIds == null || players.some(p => p.userId === mine.last_player_id))
        ? mine.last_player_id
        : null,
    lastRatingId: assigned ? mine.last_rating_id : null,
    players: playersShown,
    assessors: assessors.map(({ userId, name }) => ({
      userId,
      name: protectedNames?.get(userId) ?? name
    }))
  }
}

/** The source observations and their means. Drafts consume only explicitly imported player rows. */
export function assessmentResultRows(
  info: AssessmentDetail,
  entries: readonly EntryRow[],
  inclusions: readonly InclusionRow[]
): AssessmentResult[] {
  const rate = makePlayerRater(info.rubric)
  const numeric = info.rubric.filter(numericRating)
  const text = info.rubric.find(r => r.type === 'text')
  const key = (p: string, s: string): string => JSON.stringify([p, s])
  const byAssessor = new Map<string, EntryRow[]>()
  for (const entry of entries) {
    const id = key(entry.player_id, entry.assessor_id)
    const rows = byAssessor.get(id) ?? []
    rows.push(entry)
    byAssessor.set(id, rows)
  }
  const switches = new Map(
    inclusions.map(row => [key(row.player_id, row.assessor_id), row])
  )
  return info.players.map(player => {
    const seen = new Set<string>()
    const combined: Record<string, CombinedReading> = Object.create(null)
    for (const rating of info.rubric)
      if (rating.type !== 'text')
        combined[rating.id] = { value: null, contributors: 0 }
    const observations: AssessorObservation[] = info.assessors.map(assessor => {
      const id = key(player.userId, assessor.userId)
      const inclusion = switches.get(id)
      const readings: Record<string, number | null> = Object.create(null)
      const versions: Record<string, number> = Object.create(null)
      let note: string | null = null
      for (const entry of byAssessor.get(id) ?? []) {
        if (entry.rating_id === text?.id) note = entry.note
        else readings[entry.rating_id] = entry.reading
        versions[entry.rating_id] = entry.version
      }
      for (const r of numeric) if (readings[r.id] != null) seen.add(r.id)
      const scores = rate(readings)
      const included = inclusion?.included ?? true
      if (included)
        for (const [ratingId, cell] of Object.entries(scores)) {
          if (cell.value == null) continue
          const metric = combined[ratingId]
          metric.contributors++
          metric.value = (metric.value ?? 0) + cell.value
        }
      return {
        assessorId: assessor.userId,
        included,
        inclusionVersion: inclusion?.version ?? 0,
        scores,
        note,
        versions
      }
    })
    for (const metric of Object.values(combined))
      if (metric.value != null) metric.value /= metric.contributors
    return { ...player, observed: seen.size, combined, observations }
  })
}

/**
 * The assessment, for one who may view it. With `playerIds`, its players are
 * only those of them it holds, as a draft source's are.
 */
export async function readAssessment(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  playerIds?: readonly string[]
): Promise<AssessmentDetail> {
  return await atomic(db, async trx => {
    const a = await lockedAssessment(trx, leagueId, id, false)
    const access = await seasonAssessmentAccess(trx, actor, {
      leagueId,
      seasonId: a.season_id,
      assessmentId: id
    })
    if (!access.view) throw notFound()
    return await detail(trx, actor, a, access.admin, playerIds)
  })
}

/**
 * The assessment's results. With `playerIds` (never empty), only those
 * players' rows are read and answered: Add players asks about the few it is
 * removing, not the whole pool's ratings. With `assessorId`, only that
 * assessor's readings are, and `combined` is made of them alone: Entry draws
 * nobody else's.
 */
export async function readAssessmentResults(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  playerIds?: readonly string[],
  assessorId?: string
): Promise<AssessmentResults> {
  return await atomic(db, async trx => {
    const assessment = await readAssessment(trx, actor, leagueId, id, playerIds)
    const entries = await trx
      .selectFrom('assessment_entries')
      .selectAll()
      .where('assessment_id', '=', id)
      .$if(playerIds != null, query =>
        query.where('player_id', 'in', playerIds ?? [])
      )
      .$if(assessorId != null, query =>
        query.where('assessor_id', '=', assessorId ?? '')
      )
      .execute()
    const switches = await trx
      .selectFrom('assessment_inclusions')
      .selectAll()
      .where('assessment_id', '=', id)
      .$if(playerIds != null, query =>
        query.where('player_id', 'in', playerIds ?? [])
      )
      .$if(assessorId != null, query =>
        query.where('assessor_id', '=', assessorId ?? '')
      )
      .execute()
    const assessors =
      assessorId == null
        ? assessment.assessors
        : assessment.assessors.filter(who => who.userId === assessorId)
    return {
      assessment,
      players: assessmentResultRows(
        { ...assessment, assessors },
        entries,
        switches
      )
    }
  })
}

/**
 * What a write to the assessment moves: its own version, which its setup, its
 * people and their numbers, a removal and a merge of accounts raise, and those
 * of its readings and inclusions, which only go up.
 */
async function resultVersions(
  db: Kysely<Database>,
  id: string
): Promise<string | undefined> {
  const { rows } = await sql<{ held: string }>`
    select concat_ws('.', a.version,
      (select coalesce(sum(e.version), 0) from assessment_entries e
        where e.assessment_id = a.id),
      (select coalesce(sum(i.version), 0) from assessment_inclusions i
        where i.assessment_id = a.id)
    ) as held
    from league_assessments a
    where a.id = ${id}`.execute(db)
  return rows[0]?.held
}

/** Those versions, for this reader, as what they are, and what they asked. */
function resultsToken(
  actor: Actor,
  admin: boolean,
  id: string,
  versions: string | undefined,
  playerIds?: readonly string[],
  assessorId?: string
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        id,
        // Who names are written for, which a machine and a model change.
        actor.userId,
        readerOf(actor) ?? null,
        isSpoken(),
        admin,
        playerIds == null ? null : [...playerIds].sort(),
        assessorId ?? null,
        versions
      ])
    )
    .digest('base64url')
}

/**
 * The results with their token, or that nothing changed since the ones their
 * reader holds, whose token `since` is. Saying so reads no rows and takes no
 * lock, and only after checking that the reader may still see the assessment.
 * What the token does not cover (a name, a closed account) reaches an open
 * page within `WHOLE_AFTER_MS`, as it does an open draft board.
 */
export async function pollAssessmentResults(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  since: unknown,
  playerIds?: readonly string[],
  assessorId?: string
): Promise<(AssessmentResults & { token: string }) | { unchanged: true }> {
  const tokenOf = (admin: boolean, versions: string | undefined): string =>
    resultsToken(actor, admin, id, versions, playerIds, assessorId)
  if (since !== undefined) {
    if (typeof since !== 'string' || since === '')
      throw badRequest('Send the token of the results you hold')
    const asked = await db
      .selectFrom('league_assessments')
      .select('season_id')
      .where('id', '=', id)
      .where('league_id', '=', leagueId)
      .executeTakeFirst()
    if (asked == null) throw notFound()
    const access = await seasonAssessmentAccess(db, actor, {
      leagueId,
      seasonId: asked.season_id,
      assessmentId: id
    })
    if (!access.view) throw notFound()
    if (stands(since, tokenOf(access.admin, await resultVersions(db, id))))
      return { unchanged: true }
  }
  return await atomic(db, async trx => {
    // Before what they stand for: a change in between is read twice, not missed.
    const versions = await resultVersions(trx, id)
    const results = await readAssessmentResults(
      trx,
      actor,
      leagueId,
      id,
      playerIds,
      assessorId
    )
    const token = tokenOf(results.assessment.canAdmin, versions)
    return { ...results, token: sentToken(token) }
  })
}

/** Project only players that the caller has authorized through this draft’s saved source links. */
export async function readDraftSource(
  trx: Transaction<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  importedPlayerIds: readonly string[],
  /** For a league administrator choosing whom to import, by their full names. */
  admin = false
): Promise<AssessmentResults> {
  if (importedPlayerIds.length === 0) throw notFound()
  const a = await lockedAssessment(trx, leagueId, id, false)
  const assessment = await detail(
    trx,
    actor,
    a,
    admin,
    importedPlayerIds,
    false
  )
  const entries = await trx
    .selectFrom('assessment_entries')
    .selectAll()
    .where('assessment_id', '=', id)
    .where('player_id', 'in', importedPlayerIds)
    .execute()
  const switches = await trx
    .selectFrom('assessment_inclusions')
    .selectAll()
    .where('assessment_id', '=', id)
    .where('player_id', 'in', importedPlayerIds)
    .execute()
  return {
    assessment,
    players: assessmentResultRows(assessment, entries, switches)
  }
}
