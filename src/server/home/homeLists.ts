import { type Kysely, sql } from 'kysely'

import type { HomeSeason } from '../../common/api'
import type { GroupKind } from '../../common/groupCreation'
import { compareIds, compareNames } from '../../common/nameOrder'
import type { PublicGroup } from '../../common/publicGroups'
import { ROLE_FLAGS } from '../../common/roles'
import { guardedRows, teamsPlayedOnNow, visibleScopes } from '../access'
import { onePerson } from '../admin/people'
import type { Database } from '../db/database'
import { isRealVideo } from '../db/realVideos'
import { leaguePictures } from '../groups/leaguePictures'
import { publicGroup } from '../groups/publicSummary'
import { imageUrl } from '../media/imageUrls'
import type { SpaceSettings } from '../media/spacesHls'
import { visibleScheduleGame } from '../schedule/visibleGames'
import { divisionParticipantCounts } from '../stats/divisionTeams'
import { teamRecords } from '../stats/records'
import { followMerges } from '../teams/followMerges'

/**
 * Home's lists for one person: teams, seasons, divisions and leagues.
 *
 * A direct tie is a staff flag, a real membership, a follow, or a team a
 * guarded player plays on now, on that row itself. A row reached only because
 * a league or division flows downward, or only because the person is its admin,
 * comes after. The site-admin flag adds nothing: `visibleScopes` is asked
 * with `false`, and its `isAdmin` bit is never read.
 *
 * The account screen's Affiliations (`accountAffiliationsOf`) reads the same
 * tables, on purpose not the same way: it lists admin and team owner or
 * manager as ties, leaves the guarded players' teams to rows of their own,
 * and re-points no merged team's follow. A change to what a tie is should be
 * weighed in both.
 *
 * A follow whose group is gone is left out, and the rest of the list still
 * returns. Merged and external teams are left out. A merged team that was
 * followed is the team it became.
 */

const STAFF = new Set<string>(ROLE_FLAGS)

export interface HomeLists {
  teams: HomeRow[]
  /** The seasons of the divisions the person is in, newest first. */
  seasons: HomeSeason[]
  divisions: HomeRow[]
  leagues: HomeRow[]
}

/** A list row. Member teams and divisions carry their summary; the rest a public group. */
export type HomeRow = Record<string, unknown> & {
  id: string
  name: string
  direct: boolean
  source: 'member' | 'follow'
}

interface Followed {
  kind: GroupKind
  id: string
  group: PublicGroup
}

interface Listed<T> {
  id: string
  name: string
  at: Date | null
  direct: boolean
  entry: T
}

interface TeamRow {
  id: string
  name: string
  short_name: string | null
  logo_path: string | null
  kind: 'full' | 'external'
}

interface DivisionRow {
  id: string
  league_id: string | null
  name: string
  year: number
  term: string | null
  age_group: string | null
  logo_path: string | null
  /** The end that applies to it, `YYYY-MM-DD`. */
  endsOn: string | null
  seasonId: string | null
  seasonName: string | null
  /** Its season's first day, `YYYY-MM-DD`. */
  seasonStartsOn: string | null
  /** Its league's name; null without a league. */
  leagueName: string | null
}

const empty = (): HomeLists => ({
  teams: [],
  seasons: [],
  divisions: [],
  leagues: []
})

function when(value: Date | string | null | undefined): Date | null {
  if (value == null) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function byRecency(
  a: { at: Date | null; name: string; id: string },
  b: { at: Date | null; name: string; id: string }
): number {
  if (a.at != null && b.at != null && a.at.getTime() !== b.at.getTime())
    return b.at.getTime() - a.at.getTime()
  if (a.at != null && b.at == null) return -1
  if (a.at == null && b.at != null) return 1
  const name = compareNames(a.name, b.name)
  if (name !== 0) return name
  return a.id.localeCompare(b.id)
}

function ordered<T>(rows: Array<Listed<T>>): T[] {
  return [
    ...rows.filter(row => row.direct).sort(byRecency),
    ...rows.filter(row => !row.direct).sort(byRecency)
  ].map(row => row.entry)
}

async function loadFollows(
  db: Kysely<Database>,
  userId: string,
  space: SpaceSettings
): Promise<Followed[]> {
  const rows = await db
    .selectFrom('follows')
    .select(['group_type', 'group_id'])
    .where('user_id', '=', userId)
    .orderBy('created_at')
    .execute()
  const out: Followed[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const id =
      row.group_type === 'team'
        ? await followMerges(db, row.group_id)
        : row.group_id
    const key = `${row.group_type}:${id}`
    if (seen.has(key)) continue
    seen.add(key)
    try {
      out.push({
        kind: row.group_type,
        id,
        group: await publicGroup(db, { kind: row.group_type, id }, space)
      })
    } catch {
      // A group that has gone away is simply no longer on the list.
    }
  }
  return out
}

async function fullTeams(
  db: Kysely<Database>,
  ids: string[]
): Promise<Map<string, TeamRow>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .selectFrom('teams')
    .select(['id', 'name', 'short_name', 'logo_path', 'kind'])
    .where('id', 'in', ids)
    .where('kind', '=', 'full')
    .where('merged_into', 'is', null)
    .execute()
  return new Map(rows.map(row => [row.id, row]))
}

async function divisionRows(
  db: Kysely<Database>,
  ids: string[]
): Promise<DivisionRow[]> {
  if (ids.length === 0) return []
  // Its season and its league's name by joins in the same read: Home takes
  // no transaction.
  return await db
    .selectFrom('divisions')
    .leftJoin('seasons', 'seasons.id', 'divisions.season_id')
    .leftJoin('leagues', 'leagues.id', 'divisions.league_id')
    .select([
      'divisions.id',
      'divisions.league_id',
      'divisions.name',
      'divisions.year',
      'divisions.term',
      'divisions.age_group',
      'divisions.logo_path',
      'seasons.id as seasonId',
      'seasons.name as seasonName',
      'leagues.name as leagueName'
    ])
    .select(
      sql<string | null>`to_char(divisions.ends_on, 'YYYY-MM-DD')`.as('endsOn')
    )
    .select(
      sql<string | null>`to_char(seasons.starts_on, 'YYYY-MM-DD')`.as(
        'seasonStartsOn'
      )
    )
    .where('divisions.id', 'in', ids)
    .execute()
}

/**
 * The seasons that hold `divisions`, each once: the one that starts last
 * first, and those that start the same day by name.
 */
function seasonsOf(
  divisions: DivisionRow[],
  leagueLogos: Map<string, string | null>
): HomeSeason[] {
  const seasons = new Map<string, HomeSeason & { startsOn: string }>()
  for (const division of divisions) {
    const { seasonId: id, seasonName: name, league_id: leagueId } = division
    const startsOn = division.seasonStartsOn
    if (id == null || name == null || startsOn == null) continue
    const held = seasons.get(id)
    if (held != null) {
      held.divisions += 1
      continue
    }
    seasons.set(id, {
      id,
      name,
      leagueId,
      leagueName: division.leagueName,
      leaguePictureUrl:
        leagueId == null ? null : (leagueLogos.get(leagueId) ?? null),
      divisions: 1,
      startsOn
    })
  }
  return [...seasons.values()]
    .sort((a, b) => {
      if (a.startsOn !== b.startsOn) return compareIds(b.startsOn, a.startsOn)
      const name = compareNames(a.name, b.name)
      return name !== 0 ? name : compareIds(a.id, b.id)
    })
    .map(({ startsOn, ...season }) => season)
}

async function latestByTeam(
  db: Kysely<Database>,
  ids: string[]
): Promise<Map<string, Date | null>> {
  const out = new Map<string, Date | null>()
  if (ids.length === 0) return out
  const rows = await db
    .selectFrom('teams')
    .leftJoin('games', join =>
      join.on(eb =>
        eb.or([
          eb('games.home_team_id', '=', eb.ref('teams.id')),
          eb('games.away_team_id', '=', eb.ref('teams.id'))
        ])
      )
    )
    .select(['teams.id as id'])
    .select(eb => eb.fn.max('games.start_at').as('at'))
    .where('teams.id', 'in', ids)
    .groupBy('teams.id')
    .execute()
  for (const row of rows) out.set(row.id, when(row.at))
  return out
}

async function latestByLeague(
  db: Kysely<Database>,
  ids: string[]
): Promise<Map<string, Date | null>> {
  const out = new Map<string, Date | null>()
  if (ids.length === 0) return out
  const rows = await db
    .selectFrom('divisions')
    .innerJoin('games', 'games.division_id', 'divisions.id')
    .select(['divisions.league_id as id'])
    .select(eb => eb.fn.max('games.start_at').as('at'))
    .where('divisions.league_id', 'in', ids)
    .groupBy('divisions.league_id')
    .execute()
  for (const row of rows) {
    if (row.id != null) out.set(row.id, when(row.at))
  }
  return out
}

async function externalIdsOf(
  db: Kysely<Database>,
  ids: string[]
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (ids.length === 0) return out
  const rows = await db
    .selectFrom('external_ids')
    .select(['entity_id', 'external_id'])
    .where('entity_type', '=', 'team')
    .where('entity_id', 'in', ids)
    .orderBy('external_id')
    .execute()
  for (const row of rows) {
    const held = out.get(row.entity_id) ?? []
    held.push(row.external_id)
    out.set(row.entity_id, held)
  }
  return out
}

async function divisionCounts(
  db: Kysely<Database>,
  ids: string[]
): Promise<Map<string, { teams: number; games: number; videos: number }>> {
  const counts = new Map<
    string,
    { teams: number; games: number; videos: number }
  >()
  for (const id of ids) counts.set(id, { teams: 0, games: 0, videos: 0 })
  if (ids.length === 0) return counts
  const teamCounts = await divisionParticipantCounts(db, ids)
  for (const [id, total] of teamCounts) {
    const held = counts.get(id)
    if (held != null) held.teams = total
  }
  const gameRows = await db
    .selectFrom('games')
    .leftJoin('videos', join =>
      join.onRef('videos.game_id', '=', 'games.id').on(isRealVideo)
    )
    .select(['games.division_id as divisionId', 'games.id as gameId'])
    .select(eb => eb.fn.count<number>('videos.id').as('videoCount'))
    .where('games.division_id', 'in', ids)
    .where(visibleScheduleGame())
    .groupBy(['games.division_id', 'games.id'])
    .execute()
  for (const row of gameRows) {
    const held = row.divisionId == null ? undefined : counts.get(row.divisionId)
    if (held == null) continue
    held.games += 1
    held.videos += Number(row.videoCount)
  }
  return counts
}

function indexFollows(
  rows: Followed[]
): Record<GroupKind, Map<string, PublicGroup>> {
  const out: Record<GroupKind, Map<string, PublicGroup>> = {
    team: new Map(),
    division: new Map(),
    league: new Map()
  }
  for (const row of rows) out[row.kind].set(row.id, row.group)
  return out
}

export async function homeLists(
  db: Kysely<Database>,
  userId: string,
  space: SpaceSettings
): Promise<HomeLists> {
  const user = await db
    .selectFrom('users')
    .select(['disabled_at', 'merged_into'])
    .where('id', '=', userId)
    .executeTakeFirst()
  if (user == null || user.disabled_at != null || user.merged_into != null)
    return empty()

  const actor = await onePerson(db, userId)
  const [
    scopes,
    roles,
    memberships,
    divisionMembers,
    leagueMembers,
    follows,
    guardedTeams
  ] = await Promise.all([
    visibleScopes(db, userId, false),
    db
      .selectFrom('scope_roles')
      .select(['scope_type', 'scope_id', 'role'])
      .where('user_id', '=', userId)
      .execute(),
    db
      .selectFrom('memberships')
      .select(['team_id', 'role', 'is_player'])
      .where('user_id', '=', userId)
      .execute(),
    db
      .selectFrom('division_members')
      .select(['division_id'])
      .where('user_id', 'in', actor.userIds)
      .execute(),
    db
      .selectFrom('league_members')
      .select(['league_id'])
      .where('user_id', 'in', actor.userIds)
      .execute(),
    loadFollows(db, userId, space),
    guardedRows(db, userId).then(async ids => await teamsPlayedOnNow(db, ids))
  ])

  const followed = indexFollows(follows)
  const directTeam = new Set<string>()
  const directDivision = new Set<string>()
  const directLeague = new Set<string>()
  const visibleLeague = new Set<string>()

  for (const row of roles) {
    const flagged = STAFF.has(row.role)
    if (row.scope_type === 'team' && flagged) directTeam.add(row.scope_id)
    if (row.scope_type === 'division' && flagged)
      directDivision.add(row.scope_id)
    if (row.scope_type === 'league') {
      visibleLeague.add(row.scope_id)
      if (flagged) directLeague.add(row.scope_id)
    }
  }
  for (const row of memberships) {
    if (row.role === 'member' || row.is_player) directTeam.add(row.team_id)
  }
  for (const row of divisionMembers) directDivision.add(row.division_id)
  for (const row of leagueMembers) {
    directLeague.add(row.league_id)
    visibleLeague.add(row.league_id)
  }
  for (const id of guardedTeams) directTeam.add(id)
  for (const id of followed.team.keys()) directTeam.add(id)
  for (const id of followed.division.keys()) directDivision.add(id)
  for (const id of followed.league.keys()) directLeague.add(id)

  const full = await fullTeams(db, [
    ...new Set([...directTeam, ...scopes.teamIds])
  ])
  const divisions = await divisionRows(db, [
    ...new Set([...directDivision, ...scopes.divisionIds])
  ])
  const leagueIds = [...new Set([...directLeague, ...visibleLeague])]

  const teamSource = (id: string): 'member' | 'follow' =>
    followed.team.has(id) && !scopes.teamIds.has(id) ? 'follow' : 'member'
  const divisionSource = (id: string): 'member' | 'follow' =>
    followed.division.has(id) && !scopes.divisionIds.has(id)
      ? 'follow'
      : 'member'
  const leagueSource = (id: string): 'member' | 'follow' =>
    followed.league.has(id) && !visibleLeague.has(id) ? 'follow' : 'member'

  const listedTeamIds = [...full.keys()]
  const memberTeamIds = listedTeamIds.filter(id => teamSource(id) === 'member')
  const memberDivisions = divisions.filter(
    division => divisionSource(division.id) === 'member'
  )
  const memberDivisionIds = memberDivisions.map(division => division.id)

  const [teamAt, leagueAt, records, counts, externalIds] = await Promise.all([
    latestByTeam(db, listedTeamIds),
    latestByLeague(db, leagueIds),
    memberTeamIds.length === 0
      ? Promise.resolve([])
      : teamRecords(db, { teamIds: memberTeamIds }),
    divisionCounts(db, memberDivisionIds),
    externalIdsOf(db, memberTeamIds)
  ])

  const divisionNames = new Map<string, { name: string; year: number }>()
  const heldYear = new Map<string, number>()
  const recordDivisionIds = [
    ...new Set(
      records
        .map(record => record.divisionId)
        .filter((id): id is string => id != null)
    )
  ]
  if (recordDivisionIds.length > 0) {
    const named = await db
      .selectFrom('divisions')
      .select(['id', 'name', 'year'])
      .where('id', 'in', recordDivisionIds)
      .execute()
    for (const division of named)
      divisionNames.set(division.id, {
        name: division.name,
        year: division.year
      })
  }
  const newest = new Map<
    string,
    { w: number; l: number; t: number; divisionName: string | null }
  >()
  for (const record of records) {
    const division =
      record.divisionId == null
        ? undefined
        : divisionNames.get(record.divisionId)
    const year = division?.year ?? 0
    const held = newest.get(record.teamId)
    if (held == null || year > (heldYear.get(record.teamId) ?? 0)) {
      heldYear.set(record.teamId, year)
      newest.set(record.teamId, {
        w: record.w,
        l: record.l,
        t: record.t,
        divisionName: division?.name ?? null
      })
    }
  }

  const teams = ordered(
    listedTeamIds.map(id => {
      const row = full.get(id)!
      const direct = directTeam.has(id)
      const source = teamSource(id)
      const group = followed.team.get(id)
      const record = newest.get(id)
      const entry: HomeRow =
        source === 'follow' && group != null
          ? { ...group, direct, source }
          : {
              id: row.id,
              name: row.name,
              shortName: row.short_name,
              logoPath: row.logo_path,
              logoUrl: imageUrl(space, row.logo_path),
              record:
                record == null || record.w + record.l + record.t === 0
                  ? null
                  : {
                      w: record.w,
                      l: record.l,
                      t: record.t,
                      divisionName: record.divisionName
                    },
              externalIds: externalIds.get(id) ?? [],
              kind: row.kind,
              direct,
              source: 'member'
            }
      return {
        id: row.id,
        name: row.name,
        at: teamAt.get(id) ?? null,
        direct,
        entry
      }
    })
  )

  const leagueLogos = await leaguePictures(
    db,
    space,
    divisions.map(division => division.league_id)
  )
  const divisionEntries = ordered(
    divisions.map(division => {
      const direct = directDivision.has(division.id)
      const source = divisionSource(division.id)
      const group = followed.division.get(division.id)
      const count = counts.get(division.id) ?? { teams: 0, games: 0, videos: 0 }
      const entry: HomeRow =
        source === 'follow' && group != null
          ? { ...group, direct, source }
          : {
              id: division.id,
              leagueId: division.league_id,
              leagueName: division.leagueName,
              name: division.name,
              year: division.year,
              term: division.term,
              ageGroup: division.age_group,
              teams: count.teams,
              games: count.games,
              videos: count.videos,
              logoUrl: imageUrl(space, division.logo_path),
              leaguePictureUrl:
                division.league_id == null
                  ? null
                  : (leagueLogos.get(division.league_id) ?? null),
              season:
                division.seasonId == null || division.seasonName == null
                  ? null
                  : { id: division.seasonId, name: division.seasonName },
              endsOn: division.endsOn,
              direct,
              source: 'member'
            }
      // The latest-ending first: the season playing now or next.
      return {
        id: division.id,
        name: division.name,
        at: when(division.endsOn),
        direct,
        entry
      }
    })
  )

  const leagueGroups = new Map<string, PublicGroup>()
  for (const id of leagueIds) {
    const cached = followed.league.get(id)
    if (cached != null) {
      leagueGroups.set(id, cached)
      continue
    }
    try {
      leagueGroups.set(id, await publicGroup(db, { kind: 'league', id }, space))
    } catch {
      // A league row that has gone away is left out with the follows.
    }
  }
  const leagues = ordered(
    [...leagueGroups].map(([id, group]) => {
      const direct = directLeague.has(id)
      const source = leagueSource(id)
      return {
        id,
        name: group.name,
        at: leagueAt.get(id) ?? null,
        direct,
        entry: { ...group, direct, source }
      }
    })
  )

  return {
    teams,
    seasons: seasonsOf(memberDivisions, leagueLogos),
    divisions: divisionEntries,
    leagues
  }
}
