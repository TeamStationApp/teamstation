import { type Kysely, type RawBuilder, sql } from 'kysely'

import type {
  PoolCandidate,
  PoolCandidatePage
} from '../../common/assessmentEnrollment'
import { badRequest, notFound } from '../../common/errors'
import { asPlayerSettingsName } from '../../common/playerSettings'
import { wordsOf } from '../../common/search/match'
import { lockPlayerEdits } from '../admin/people'
import type { Actor } from '../auth/sessions'
import { lockKeysShared } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { requireGroupAdmin } from '../groups/rights'
import { adminReadsInFull } from '../seasons/players'
import { findSlug } from '../slugs/slugs'
import { shortNamesOf } from '../users/nameBook'
import { readerOf } from '../users/readerNames'
import { shownMatches } from '../users/rosterCandidates'
import {
  eligibleAssessor,
  eligibleAssessorOne,
  eligiblePoolPlayer,
  eligiblePoolPlayerOne,
  leagueTeams
} from './access'
import { readPlayerRegistrations } from './playerRegistrations'

type Query = Record<string, unknown>
function parameter(query: Query, name: string): string | undefined {
  const value = query[name]
  if (value === undefined) return undefined
  if (
    typeof value !== 'string' ||
    value.length > 180 ||
    (name !== 'q' && value.trim() === '')
  )
    throw badRequest('Invalid ' + name)
  return value.trim()
}

interface Filter {
  leagueId: string
  season?: string
  role?: string
  sourceTeam?: string
  sourceDivision?: string
  after?: string
  q: string
  limit: number
}
export function selectionQuery(query: Query, teams: boolean): Filter {
  const allowed = teams
    ? ['draftLeague', 'season', 'q', 'after', 'limit']
    : [
        'poolLeague',
        'poolRole',
        'q',
        'after',
        'limit',
        'sourceTeam',
        'sourceDivision'
      ]
  if (Object.keys(query).some(key => !allowed.includes(key)))
    throw badRequest(
      'Pool search cannot be combined with other collection filters'
    )
  const leagueId = parameter(query, teams ? 'draftLeague' : 'poolLeague')
  const season = parameter(query, 'season')
  const role = parameter(query, 'poolRole')
  if (
    leagueId == null ||
    (teams ? season == null : role !== 'player' && role !== 'assessor')
  )
    throw badRequest(
      teams
        ? 'draftLeague requires one season'
        : 'poolLeague requires poolRole=player or assessor'
    )
  const sourceTeam = parameter(query, 'sourceTeam')
  const sourceDivision = parameter(query, 'sourceDivision')
  if (role === 'assessor' && (sourceTeam != null || sourceDivision != null))
    throw badRequest('Historical filters apply only to players')
  const limit = Number(parameter(query, 'limit') ?? '50')
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw badRequest('limit must be 1 to 100')
  return {
    leagueId,
    season,
    role,
    sourceTeam,
    sourceDivision,
    limit,
    q: (parameter(query, 'q') ?? '').toLocaleLowerCase(),
    after: parameter(query, 'after')
  }
}

/**
 * Whether `teams` may draft in the season by its place (`st`, a
 * `division_teams` row) in one division (`s`) of it: it plays there, and
 * belongs to the league or is managed by that division.
 */
export function draftTeamIn(
  leagueId: string,
  seasonId: string | RawBuilder<string>
): RawBuilder<boolean> {
  return sql<boolean>`teams.kind='full' and teams.merged_into is null
    and st.active and s.season_id = ${seasonId} and s.league_id = ${leagueId}
    and (teams.league_id = ${leagueId} or exists (
      select 1 from division_team_parents p where p.team_id=teams.id and p.division_id=s.id))`
}

/**
 * Whether `teams` may draft in the season: active in any division of it
 * (`draftTeamIn`). The one test for draft setup's Add teams, its write, and
 * every later read.
 */
export function draftTeamEligible(
  leagueId: string,
  seasonId: string | RawBuilder<string>
): RawBuilder<boolean> {
  return sql<boolean>`exists (
    select 1 from division_teams st join divisions s on s.id = st.division_id
    where st.team_id = teams.id and ${draftTeamIn(leagueId, seasonId)})`
}

function page(items: PoolCandidate[], limit: number): PoolCandidatePage {
  return {
    items: items.slice(0, limit),
    nextCursor: items.length > limit ? items[limit - 1].id : null
  }
}

/**
 * A page of the season's eligible teams whose name holds `q`, or the one of
 * them a whole slug names. `db` is the pool: a slug that names nothing is a
 * write (`findSlug`).
 */
export async function draftTeamCandidates(
  db: Kysely<Database>,
  actor: Actor,
  query: Query
): Promise<PoolCandidatePage> {
  const { leagueId, season, q, after, limit } = selectionQuery(query, true)
  await requireGroupAdmin(db, actor, { kind: 'league', id: leagueId })
  const record = await db
    .selectFrom('seasons')
    .select('id')
    .where('id', '=', season!)
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  if (record == null) throw notFound()
  const eligible = db
    .selectFrom('teams')
    .select(['id', 'name'])
    .where(draftTeamEligible(leagueId, season!))
  const slug =
    after == null ? await findSlug(db, actor, q, ['team']) : undefined
  if (slug != null) {
    const team = await eligible.where('id', '=', slug.id).executeTakeFirst()
    if (team != null) return page([{ ...team, sources: [] }], limit)
  }
  const rows = await eligible
    .$if(after != null, b => b.where('id', '>', after!))
    .where(sql<boolean>`strpos(lower(teams.name), ${q}) > 0`)
    .orderBy('id')
    .limit(limit + 1)
    .execute()
  return page(
    rows.map(t => ({ ...t, sources: [] })),
    limit
  )
}

export async function priorTeamChoices(
  db: Kysely<Database>,
  actor: Actor,
  query: Query
): Promise<Array<{ id: string; name: string }>> {
  const leagueId = parameter(query, 'poolLeague')
  if (leagueId == null || Object.keys(query).length !== 1)
    throw badRequest(
      'poolLeague requires a single league and no other team filters'
    )
  await requireGroupAdmin(db, actor, { kind: 'league', id: leagueId })
  return await db
    .selectFrom('teams')
    .select(['id', 'name'])
    .where(sql<boolean>`teams.id in (${leagueTeams(leagueId)})`)
    .orderBy('name')
    .orderBy('id')
    .execute()
}

type HistoryFilter = Pick<Filter, 'leagueId' | 'sourceTeam' | 'sourceDivision'>
function history(filter: HistoryFilter): RawBuilder<unknown> {
  const { leagueId, sourceTeam, sourceDivision } = filter
  // A player's affiliation in another league is never revealed by a match here.
  return sql`from memberships m join teams t on t.id=m.team_id
    left join (division_teams st join divisions s on s.id=st.division_id)
      on st.team_id=t.id and s.league_id=${leagueId}
      and (m.joined_at at time zone s.timezone)::date <= s.ends_on
    where m.user_id=users.id and m.is_player and t.id in (${leagueTeams(leagueId)})
    ${sourceTeam == null ? sql`` : sql`and t.id=${sourceTeam}`}
    ${sourceDivision == null ? sql`` : sql`and s.id=${sourceDivision}`}`
}

function historyLabels(sources: RawBuilder<unknown>): RawBuilder<string[]> {
  return sql<
    string[]
  >`array(select distinct concat_ws(' · ', t.name, s.name, s.age_group) ${sources} order by 1)`
}

/** Show the same league-scoped roster history as pool search when a name has several matches. */
export async function matchHistories(
  db: Kysely<Database>,
  leagueId: string,
  ids: string[]
): Promise<Map<string, string[]>> {
  if (ids.length < 2) return new Map()
  const people = await db
    .selectFrom('users')
    .select(['users.id', historyLabels(history({ leagueId })).as('sources')])
    .where('users.id', 'in', ids)
    .execute()
  return new Map(people.map(person => [person.id, person.sources]))
}

/**
 * A page of the league's players or assessors found by name, or the one of
 * them a whole slug names. `db` is the pool: a slug that names nothing is a
 * write (`findSlug`).
 */
export async function assessmentCandidates(
  db: Kysely<Database>,
  actor: Actor,
  query: Query
): Promise<PoolCandidatePage> {
  const f = selectionQuery(query, false)
  await requireGroupAdmin(db, actor, { kind: 'league', id: f.leagueId })
  const sources = history(f)
  const filtering = f.sourceTeam != null || f.sourceDivision != null
  const base = db
    .selectFrom('users')
    .select(['users.id', 'users.first_name', 'users.last_name'])
    .select(
      (f.role === 'assessor'
        ? sql<string[]>`array[]::text[]`
        : historyLabels(sources)
      ).as('sources')
    )
    .$if(filtering, b => b.where(sql<boolean>`exists(select 1 ${sources})`))
  // The league's people are found by name too, so the guessing limit hides
  // none of them.
  const slug =
    f.after == null ? await findSlug(db, actor, f.q, ['user']) : undefined
  if (slug != null) {
    const eligible =
      f.role === 'assessor' ? eligibleAssessorOne : eligiblePoolPlayerOne
    const row = await base
      .where('users.id', '=', slug.id)
      .where(eligible(f.leagueId))
      .executeTakeFirst()
    if (row != null) {
      const names = await shortNamesOf(db, [row.id], {
        reader: readerOf(actor)
      })
      const name = names.get(row.id) ?? ''
      return page([{ id: row.id, name, sources: row.sources }], f.limit)
    }
  }
  // A sparse search may return an empty page. Continue from the last inspected
  // identity so naming and history work stay bounded on every request.
  const scan = f.q === '' ? f.limit : 100
  const rows = await base
    .where(
      f.role === 'assessor'
        ? eligibleAssessor(f.leagueId)
        : eligiblePoolPlayer(f.leagueId)
    )
    .$if(f.after != null, b => b.where('users.id', '>', f.after!))
    .orderBy('users.id')
    .limit(scan + 1)
    .execute()
  const inspected = rows.slice(0, scan)
  const names = await shortNamesOf(
    db,
    inspected.map(r => r.id),
    {
      reader: readerOf(actor),
      ...(f.role === 'player' && { readsFull: adminReadsInFull })
    }
  )
  const words = wordsOf(f.q)
  const items: PoolCandidate[] = []
  for (const [index, row] of inspected.entries()) {
    const name = names.get(row.id) ?? ''
    if (
      name.toLocaleLowerCase().includes(f.q) ||
      (words.length > 0 && shownMatches(words, name, row))
    )
      items.push({ id: row.id, name, sources: row.sources })
    if (items.length === f.limit && index + 1 < rows.length)
      return { items, nextCursor: row.id }
  }
  return {
    items,
    nextCursor: rows.length > scan ? inspected[scan - 1].id : null
  }
}

export interface RegistrationMatch {
  userId: string
  name: string
  registrationVersion: number
  sources?: string[]
}

/** Both supplied parts are a known name. A single part can only match a visible single-part name. */
export async function registrationMatches(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  name: ReturnType<typeof asPlayerSettingsName>
): Promise<RegistrationMatch[]> {
  const partial = name.firstName === '' || name.lastName === ''
  const entered = name.firstName === '' ? name.lastName : name.firstName
  const column = name.firstName === '' ? 'users.last_name' : 'users.first_name'
  const other = name.firstName === '' ? 'users.first_name' : 'users.last_name'
  const budget = partial ? 500 : 50
  let candidates = db
    .selectFrom('users')
    .select('users.id')
    .where(eligiblePoolPlayer(leagueId))
  if (partial) {
    candidates = candidates
      .where(sql<boolean>`coalesce(trim(${sql.ref(other)}),'')=''`)
      .where(
        sql<boolean>`lower(left(trim(${sql.ref(column)}), 1)) = lower(left(${entered}, 1))`
      )
  } else {
    candidates = candidates
      .where(
        sql<boolean>`lower(trim(users.first_name)) = lower(${name.firstName})`
      )
      .where(
        sql<boolean>`lower(trim(users.last_name)) = lower(${name.lastName})`
      )
  }
  const rows = await candidates
    .orderBy('users.id')
    .limit(budget + 1)
    .execute()
  if (rows.length > budget)
    throw badRequest('Too many matches. Choose a player from the pool search.')
  const ids = rows.map(row => row.id)
  const names = await shortNamesOf(db, ids, {
    reader: readerOf(actor),
    readsFull: adminReadsInFull
  })
  const matched = partial
    ? ids.filter(id => names.get(id)?.toLowerCase() === entered.toLowerCase())
    : ids
  const registrations = await readPlayerRegistrations(db, leagueId, matched)
  const histories = await matchHistories(db, leagueId, matched)
  return matched.map(userId => ({
    ...(histories.has(userId) && { sources: histories.get(userId) }),
    userId,
    name: names.get(userId) ?? '',
    registrationVersion: registrations.get(userId)!.version
  }))
}

export async function reviewRegistrationMatches(
  db: Kysely<Database>,
  actor: Actor,
  query: Query
): Promise<{ matches: RegistrationMatch[] }> {
  const {
    registrationFirstName: firstName,
    registrationLastName: lastName,
    ...pool
  } = query
  const { leagueId, role } = selectionQuery(pool, false)
  if (role !== 'player' || Object.keys(pool).length !== 2)
    throw badRequest(
      'Use only the league and player pool filters for registration matching.'
    )
  let name
  try {
    name = asPlayerSettingsName({ firstName, lastName })
  } catch {
    throw badRequest('Enter a player name')
  }
  return await atomic(db, async trx => {
    await lockKeysShared(trx, ['creation:parent-graph'])
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    await lockPlayerEdits(trx)
    return { matches: await registrationMatches(trx, actor, leagueId, name) }
  })
}
