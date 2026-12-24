import type { Kysely } from 'kysely'

import { notFound } from '../../common/errors'
import type { AssessmentPersonDetail } from '../../common/leagueAssessments'
import { fullNameGrants, visibleScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { imageUrl } from '../media/imageUrls'
import type { SpaceSettings } from '../media/spacesHls'
import { PERSON_ASSOCIATIONS_MAX } from '../search/engine'
import { personAffiliations } from '../users/personAffiliations'
import { readerOf } from '../users/readerNames'
import { seasonAssessmentAccess } from './access'

/** One person of a page, and the picture path the page's read found. */
export interface PersonRow {
  userId: string
  avatarPath: string | null
}

/**
 * Each of these people's picture and associations line, as the Search
 * screen draws a person (`searchOnce`): the avatar from the path already
 * read, and one `personAffiliations` over them all, with the reader's
 * scopes and grants read once. Read on `db` with no transaction open, a
 * fixed number of statements however many people there are.
 */
export async function personDetails(
  db: Kysely<Database>,
  actor: Actor,
  space: SpaceSettings,
  rows: readonly PersonRow[]
): Promise<AssessmentPersonDetail[]> {
  if (rows.length === 0) return []
  const [scopes, grants] = await Promise.all([
    visibleScopes(db, actor.userId, actor.isAdmin),
    fullNameGrants(db, actor.userId)
  ])
  const lines = await personAffiliations(
    db,
    rows.map(row => row.userId),
    {
      reader: readerOf(actor),
      scopes,
      grants,
      budget: PERSON_ASSOCIATIONS_MAX
    }
  )
  return rows.map(row => ({
    userId: row.userId,
    avatarUrl: imageUrl(space, row.avatarPath),
    associations: lines.get(row.userId) ?? ''
  }))
}

/**
 * The Add players and Add assessors pages' added people, each with the
 * picture and associations line Search draws them with. Whoever may read
 * the assessment (`readAssessment`'s check) may read them; anybody else, or
 * an assessment not in this league, gets 404. The check and the list are
 * one short read without a row lock; the lines are read after it commits.
 */
export async function readAssessmentPeople(
  db: Kysely<Database>,
  actor: Actor,
  space: SpaceSettings,
  leagueId: string,
  assessmentId: string,
  role: 'player' | 'assessor'
): Promise<{ people: AssessmentPersonDetail[] }> {
  const rows = await atomic(db, async trx => {
    const assessment = await trx
      .selectFrom('league_assessments')
      .select(['id', 'season_id'])
      .where('id', '=', assessmentId)
      .where('league_id', '=', leagueId)
      .executeTakeFirst()
    if (assessment == null) throw notFound()
    const access = await seasonAssessmentAccess(trx, actor, {
      leagueId,
      seasonId: assessment.season_id,
      assessmentId
    })
    if (!access.view) throw notFound()
    // The join `detail()` makes, with each person's picture path.
    if (role === 'player')
      return await trx
        .selectFrom('assessment_players as p')
        .innerJoin('users', 'users.id', 'p.user_id')
        .select(['p.user_id as userId', 'users.avatar_path as avatarPath'])
        .where('p.assessment_id', '=', assessmentId)
        .orderBy('p.user_id')
        .execute()
    return await trx
      .selectFrom('assessment_assessors as s')
      .innerJoin('users', 'users.id', 's.user_id')
      .select(['s.user_id as userId', 'users.avatar_path as avatarPath'])
      .where('s.assessment_id', '=', assessmentId)
      .orderBy('s.user_id')
      .execute()
  })
  return { people: await personDetails(db, actor, space, rows) }
}
