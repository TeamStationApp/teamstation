import { type Kysely, sql, type Transaction } from 'kysely'

import {
  type DraftMetricMapping,
  type DraftRatings,
  draftRatings
} from '../../common/draftRatings'
import { badRequest, notFound } from '../../common/errors'
import { leagueAgeOn } from '../../common/leagueAge'
import {
  type DraftBoard,
  type DraftList,
  type DraftState,
  type DraftSummary,
  type DraftTeamPage,
  teamOnTurn
} from '../../common/leagueDrafts'
import { lockPlayerEdits } from '../admin/people'
import {
  draftTeamCandidates,
  draftTeamEligible
} from '../assessments/candidates'
import { readPlayerRegistrations } from '../assessments/playerRegistrations'
import { readDraftSource } from '../assessments/results'
import type { Actor } from '../auth/sessions'
import { lockKeysShared } from '../db/advisoryLocks'
import { anyOf } from '../db/anyOf'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { canAdminister } from '../groups/rights'
import type { SpaceSettings } from '../media/spacesHls'
import { adminReadsInFull } from '../seasons/players'
import { leagueSeason } from '../seasons/seasons'
import { rowsOfPeople } from '../teams/teamStaff'
import { shortNamesOf } from '../users/nameBook'
import { isSpoken, readerOf } from '../users/readerNames'
import { survivorsOf } from '../users/survivors'
import {
  boardToken,
  ratingsToken,
  sentToken,
  sharedRatings,
  stands
} from './boardToken'
import { teamLines } from './teamLines'
import {
  type DraftRow,
  draftTeams,
  lockedDraft,
  poolIds,
  poolStanding,
  readDraft,
  representativeRows
} from './turns'

function summary(
  draft: Pick<
    DraftRow,
    | 'id'
    | 'league_id'
    | 'season_id'
    | 'name'
    | 'state'
    | 'version'
    | 'pick_order'
  >,
  seasonName: string
): DraftSummary {
  return {
    id: draft.id,
    leagueId: draft.league_id,
    season: { id: draft.season_id, name: seasonName },
    name: draft.name,
    state: draft.state,
    version: draft.version,
    pickOrder: draft.pick_order
  }
}

/**
 * The league's drafts the actor may see, newest first. With `states` (Home's
 * read, which only names a draft and opens its board), only those in one of
 * them, read outside any transaction and under no lock: the board's own read
 * checks the parent graph when it opens. Without, the Drafts screen's read
 * holds the shared parent-graph lock in its transaction. With `seasonId`,
 * only that season's.
 */
export async function listDrafts(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  states?: readonly DraftState[],
  seasonId?: string
): Promise<DraftList> {
  if (states != null && states.length > 0)
    return await draftSummaries(db, actor, leagueId, states, seasonId)
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    return await draftSummaries(trx, actor, leagueId, undefined, seasonId)
  })
}

async function draftSummaries(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  states?: readonly DraftState[],
  seasonId?: string
): Promise<DraftList> {
  const canAdmin = await canAdminister(db, actor, {
    kind: 'league',
    id: leagueId
  })
  const season =
    seasonId == null ? undefined : await leagueSeason(db, leagueId, seasonId)
  let selection = db
    .selectFrom('league_drafts')
    .innerJoin('seasons', 'seasons.id', 'league_drafts.season_id')
    .select([
      'league_drafts.id',
      'league_drafts.league_id',
      'league_drafts.season_id',
      'league_drafts.name',
      'league_drafts.state',
      'league_drafts.version',
      'league_drafts.pick_order',
      'seasons.name as seasonName'
    ])
    .where('league_drafts.league_id', '=', leagueId)
    .$if(seasonId != null, query =>
      query.where('league_drafts.season_id', '=', seasonId!)
    )
  if (!canAdmin) {
    const identities = await rowsOfPeople(db, [actor.userId])
    selection = selection.where(eb =>
      eb.exists(
        eb
          .selectFrom('draft_teams')
          .innerJoin('teams', 'teams.id', 'draft_teams.team_id')
          .innerJoin('scope_roles', 'scope_roles.scope_id', 'teams.id')
          .select('draft_teams.draft_id')
          .whereRef('draft_teams.draft_id', '=', 'league_drafts.id')
          .where('scope_roles.is_head_coach', '=', true)
          .where('scope_roles.user_id', '=', anyOf(identities))
          .where(
            draftTeamEligible(leagueId, sql.ref('league_drafts.season_id'))
          )
      )
    )
  }
  const wanted =
    states == null
      ? selection
      : selection.where('league_drafts.state', 'in', states)
  const records = await wanted
    .orderBy('league_drafts.created_at', 'desc')
    .orderBy('league_drafts.id')
    .execute()
  const drafts = records.map(row => summary(row, row.seasonName))
  // Nothing found is not found to who may see none of the league's drafts;
  // where only the states left none, the answer is an empty list.
  if (
    !canAdmin &&
    drafts.length === 0 &&
    (states == null || (await selection.limit(1).execute()).length === 0)
  )
    throw notFound()
  return { canAdmin, ...(season == null ? {} : { season }), drafts }
}

export function draftFieldKeys(pool: DraftRatings): Set<string> {
  return new Set(
    pool.metrics.flatMap(m =>
      m.sources.map(s => JSON.stringify([s.assessmentId, s.rating.id]))
    )
  )
}

/**
 * The pool with its ratings. `admin`, whom the pool's names are for: a
 * league's administrator reads them in full, a head coach as their own
 * grants say. With `token` (`ratingsToken`), the ratings are those every
 * board of the draft shares while it stands.
 */
export async function projectPool(
  trx: Transaction<Database>,
  actor: Actor,
  draft: DraftRow,
  mappings?: DraftMetricMapping[],
  projectedRows?: Map<string, string>,
  admin = false,
  token?: string
): Promise<DraftRatings> {
  await lockPlayerEdits(trx)
  const representatives =
    projectedRows ??
    representativeRows(await survivorsOf(trx, await poolIds(trx, draft.id)))
  const ids = [...new Set(representatives.values())]
  const names = await shortNamesOf(trx, ids, {
    reader: readerOf(actor),
    ...(admin && { readsFull: adminReadsInFull })
  })
  const pool = ids.map(userId => ({ userId, name: names.get(userId) ?? '' }))
  const work = async (people: typeof pool): Promise<DraftRatings> =>
    await rate(trx, actor, draft, people, representatives, mappings)
  // Speech reads an assessor's short name, so its ratings are its own.
  if (token == null || isSpoken()) return await work(pool)
  const shared = await sharedRatings(
    draft.id,
    JSON.stringify([token, [...representatives]]),
    async () => await work(ids.map(userId => ({ userId, name: '' })))
  )
  return {
    ...shared,
    players: shared.players.map(player => ({
      ...player,
      name: names.get(player.userId) ?? ''
    }))
  }
}

/** The pool's ratings, from every assessment its players were imported from. */
async function rate(
  trx: Transaction<Database>,
  actor: Actor,
  draft: DraftRow,
  pool: Array<{ userId: string; name: string }>,
  representatives: Map<string, string>,
  mappings?: DraftMetricMapping[]
): Promise<DraftRatings> {
  const links = await trx
    .selectFrom('draft_player_sources')
    .select(['assessment_id', 'user_id'])
    .where('draft_id', '=', draft.id)
    .orderBy('assessment_id')
    .orderBy('user_id')
    .execute()
  const bySource = new Map<string, string[]>()
  for (const row of links) {
    const players = bySource.get(row.assessment_id) ?? []
    players.push(row.user_id)
    bySource.set(row.assessment_id, players)
  }
  const sources = []
  for (const [id, importedPlayerIds] of bySource) {
    const current = await readDraftSource(
      trx,
      actor,
      draft.league_id,
      id,
      importedPlayerIds
    )
    sources.push({ ...current, importedPlayerIds })
  }
  return draftRatings(pool, sources, mappings ?? draft.mappings, {
    representatives,
    reviewConflicts: mappings == null
  })
}

/**
 * The board, or that nothing changed since the one its reader holds, whose
 * token `since` is. Saying so takes no transaction and no lock, and still
 * checks that the reader may see the board. While somebody is writing to the
 * draft, as a publish does for seconds, nothing has changed yet: the reader
 * keeps the board they hold and asks again, rather than wait behind the write.
 */
export async function pollDraftBoard(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string,
  since: unknown
): Promise<DraftBoard | { unchanged: true }> {
  if (since !== undefined) {
    if (typeof since !== 'string' || since === '')
      throw badRequest('Send the token of the board you hold')
    const draft = await readDraft(db, leagueId, id)
    const canAdmin = await requireBoard(db, actor, draft)
    const ratings = await ratingsToken(db, draft)
    if (stands(since, await boardToken(db, actor, draft, canAdmin, ratings)))
      return { unchanged: true }
    const free = await db
      .selectFrom('league_drafts')
      .select('id')
      .where('id', '=', id)
      .forShare()
      .skipLocked()
      .executeTakeFirst()
    if (free == null) return { unchanged: true }
  }
  return await readDraftBoard(db, actor, leagueId, id)
}

/** 404 unless the actor may see the draft's board; whether they administer it. */
async function requireBoard(
  db: Kysely<Database>,
  actor: Actor,
  draft: DraftRow,
  teams?: ReadonlyArray<{ managerId: string | null }>
): Promise<boolean> {
  const canAdmin = await canAdminister(db, actor, {
    kind: 'league',
    id: draft.league_id
  })
  if (
    !canAdmin &&
    !(teams ?? (await draftTeams(db, draft))).some(
      team => team.managerId === actor.userId
    )
  )
    throw notFound()
  return canAdmin
}

export async function readDraftBoard(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  id: string
): Promise<DraftBoard> {
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    const draft = await lockedDraft(trx, leagueId, id)
    const teams = await draftTeams(trx, draft)
    const canAdmin = await requireBoard(trx, actor, draft, teams)
    // Before what they stand for: a change in between is read twice, not missed.
    const ratings = await ratingsToken(trx, draft)
    const token = await boardToken(trx, actor, draft, canAdmin, ratings)
    await lockPlayerEdits(trx)
    const ids = await poolIds(trx, id)
    const survivors = await survivorsOf(trx, ids)
    const representatives = representativeRows(survivors)
    const pool = await projectPool(
      trx,
      actor,
      draft,
      undefined,
      representatives,
      canAdmin,
      ratings
    )
    const history = await trx
      .selectFrom('draft_picks')
      .selectAll()
      .where('draft_id', '=', id)
      .orderBy('created_at')
      .orderBy('turn')
      .execute()
    const picks = history.map(p => ({
      id: p.id,
      teamId: p.team_id,
      playerId: representatives.get(p.player_id)!,
      originalPlayerId: p.player_id,
      turn: p.turn,
      actorId: p.actor_id,
      proxy: p.proxy,
      at: p.created_at.toISOString(),
      undoneAt: p.undone_at?.toISOString() ?? null,
      undoneBy: p.undone_by
    }))
    const pickedIds = new Set(
      picks.filter(p => p.undoneAt == null).map(p => p.playerId)
    )
    const { available, pickedIn } = await poolStanding(trx, draft, ids, [
      ...pickedIds
    ])
    const unavailablePlayerIds = [...new Set(representatives.values())].filter(
      id => !available.has(id) && !pickedIds.has(id)
    )
    const season = await trx
      .selectFrom('seasons')
      .innerJoin('leagues', 'leagues.id', 'seasons.league_id')
      .select([
        'seasons.name',
        sql<number>`extract(year from seasons.starts_on)::integer`.as('year'),
        sql<string | null>`to_char(leagues.league_age_cutoff, 'YYYY-MM-DD')`.as(
          'cutoff'
        )
      ])
      .where('seasons.id', '=', draft.season_id)
      .executeTakeFirstOrThrow()
    const birthdays =
      season.cutoff == null || ids.length === 0
        ? []
        : await trx
            .selectFrom('users')
            .select(['id', 'birth_year', 'birth_month'])
            .where('id', '=', anyOf([...new Set(survivors.values())]))
            .execute()
    // The birthdays are read by survivor already: no second merge walk.
    const registrations = await readPlayerRegistrations(
      trx,
      leagueId,
      birthdays.map(person => person.id),
      { survivors: true }
    )
    const ages = new Map(
      birthdays.map(p => [
        p.id,
        leagueAgeOn(
          season.cutoff,
          p.birth_year,
          p.birth_month,
          registrations.get(p.id)?.birthDate
        )
      ])
    )
    const nextTeamId =
      ['published', 'finished'].includes(draft.state) ||
      teams.some(t => !t.affiliated)
        ? null
        : (teamOnTurn(
            teams,
            picks.filter(p => p.undoneAt == null).length,
            draft.pick_order
          )?.teamId ?? null)
    const fields = draftFieldKeys(pool)
    return {
      ...summary(draft, season.name),
      ...pool,
      token: sentToken(token),
      leagueAgeCutoff: season.cutoff,
      seasonYear: season.year,
      players: pool.players.map(p => ({
        ...p,
        leagueAge: ages.get(survivors.get(p.userId)!) ?? null
      })),
      unavailablePlayerIds,
      pickedElsewhere: unavailablePlayerIds.flatMap(userId => {
        const other = pickedIn.get(userId)
        return other == null ? [] : [{ userId, draft: other }]
      }),
      canAdmin,
      teams,
      picks,
      nextTeamId,
      mappings: draft.mappings.filter(
        m =>
          fields.has(JSON.stringify([m.assessmentId, m.ratingId])) &&
          fields.has(JSON.stringify([m.targetAssessmentId, m.targetRatingId]))
      )
    }
  })
}

/**
 * Draft setup's Add teams: a page of the season's eligible teams
 * (`draftTeamCandidates`), each with the picture, city line and associations
 * the Search screen draws a team with (`teamLines`).
 */
export async function draftTeamSearch(
  db: Kysely<Database>,
  actor: Actor,
  space: SpaceSettings,
  query: Record<string, unknown>
): Promise<DraftTeamPage> {
  const page = await draftTeamCandidates(db, actor, query)
  const lines = await teamLines(
    db,
    actor,
    space,
    page.items.map(item => item.id)
  )
  return {
    items: page.items.map(item => ({ ...item, ...lines.get(item.id)! })),
    nextCursor: page.nextCursor
  }
}
