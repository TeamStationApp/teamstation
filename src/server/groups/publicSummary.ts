import { type Kysely, sql } from 'kysely'

import type { Page } from '../../common/api'
import { notFound } from '../../common/errors'
import { resolveGameRules } from '../../common/gameRules/resolve'
import {
  calendarDateText,
  type GroupKind,
  type GroupRef
} from '../../common/groupCreation'
import { asLocality } from '../../common/locality'
import { compareNames } from '../../common/nameOrder'
import {
  asPlayingTimeRules,
  type PlayingTimeRules
} from '../../common/playingTimeRules'
import type {
  GroupBrief,
  GroupDetail,
  PublicGame,
  PublicGroup,
  TeamBrief
} from '../../common/publicGroups'
import { publicStaffName } from '../../common/publicStaffName'
import { servedGameRules } from '../../common/servedGameRules'
import {
  canManageRoster,
  givenRoleLevelsOnTeam,
  nonMemberTeam,
  roleScopes,
  seesPeopleOf,
  visibleScopes
} from '../access'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { isRealVideo } from '../db/realVideos'
import { eventWindow, type ParsedEventList } from '../events/eventListQuery'
import { groupLevels } from '../gameRules/chain'
import { gameIsLive } from '../games/gameLive'
import { officialResultOf, officialScoreSql } from '../games/officialResult'
import { hasScoringEventsSql } from '../games/scoringActivity'
import { imageUrl, PROFILE_SIZE } from '../media/imageUrls'
import type { SpaceSettings } from '../media/spacesHls'
import { inSchedule, listCounts } from '../routes/divisions'
import { annotatePending, pendingSchedule } from '../schedule/pendingProjection'
import { inListOrder, pageOfHeld } from '../schedule/scheduleCursor'
import { visibleScheduleGame } from '../schedule/visibleGames'
import { listedIn } from '../seasons/crossDivision'
import { followMerges } from '../teams/followMerges'
import { teamHeadCoach } from '../teams/teamHeadCoach'
import { assignedUmpireGames } from '../umpires/presence'
import { loadPlayerNamePrivacy } from './playerNamePrivacy'
import { administersDivision, canAdminister, canManagePeople } from './rights'

/**
 * Parents and children come league first, then divisions, then teams: the
 * order 1.x answered in, kept by rank rather than by the kinds' names, which
 * no longer sort that way.
 */
const KIND_ORDER: Record<GroupKind, number> = {
  league: 0,
  division: 1,
  team: 2
}

/**
 * A stored locality as a public group carries it. Older installed clients
 * bound its optional place reference to 30 characters, so a longer one is
 * left out here; storage and the opt-in city lookup keep the full id.
 */
export function servedLocality(stored: unknown): PublicGroup['locality'] {
  const locality = stored == null ? null : asLocality(stored)
  if (locality?.placeId != null && locality.placeId.length > 30)
    locality.placeId = null
  return locality
}

export async function publicGroup(
  db: Kysely<Database>,
  ref: GroupRef,
  space: SpaceSettings
): Promise<PublicGroup> {
  const table =
    ref.kind === 'league'
      ? 'leagues'
      : ref.kind === 'division'
        ? 'divisions'
        : 'teams'
  const row = await db
    .selectFrom(table)
    .selectAll()
    .$if(ref.kind === 'league', qb =>
      qb.select(
        sql<string | null>`to_char(league_age_cutoff, 'YYYY-MM-DD')`.as(
          'cutoff'
        )
      )
    )
    .where('id', '=', ref.id)
    .executeTakeFirst()
  if (row == null) throw notFound()
  const parentNames: string[] = []
  let leaguePictureUrl: string | null = null
  // A division's season, read with its league: only a league division has one.
  let season: PublicGroup['season'] = null
  if ('league_id' in row && row.league_id != null) {
    const seasonId = 'season_id' in row ? row.season_id : null
    const parent = await db
      .selectFrom('leagues')
      .leftJoin('seasons', join =>
        join
          .onRef('seasons.league_id', '=', 'leagues.id')
          .on('seasons.id', '=', seasonId ?? '')
      )
      .select([
        'leagues.name',
        'leagues.logo_path',
        'seasons.id as seasonId',
        'seasons.name as seasonName'
      ])
      .where('leagues.id', '=', row.league_id)
      .executeTakeFirst()
    if (parent != null) parentNames.push(parent.name)
    if (parent?.seasonId != null && parent.seasonName != null)
      season = { id: parent.seasonId, name: parent.seasonName }
    // A division with no picture of its own is drawn with its league's.
    if (parent != null && ref.kind === 'division')
      leaguePictureUrl = imageUrl(space, parent.logo_path, PROFILE_SIZE)
  }
  if (ref.kind === 'team') {
    const parents = await db
      .selectFrom('division_team_parents')
      .innerJoin(
        'divisions',
        'divisions.id',
        'division_team_parents.division_id'
      )
      .select('divisions.name')
      .where('team_id', '=', ref.id)
      .orderBy('starts_on', ob => ob.desc().nullsLast())
      .orderBy('ends_on', ob => ob.desc().nullsLast())
      .orderBy('divisions.id')
      .execute()
    parentNames.push(...parents.map(parent => parent.name))
  }
  let locality: unknown = 'locality' in row ? row.locality : null
  if (ref.kind === 'division' && 'league_id' in row && row.league_id != null)
    locality =
      (
        await db
          .selectFrom('leagues')
          .select('locality')
          .where('id', '=', row.league_id)
          .executeTakeFirst()
      )?.locality ?? null
  return {
    id: row.id,
    kind: ref.kind,
    name: row.name,
    ...(ref.kind === 'league' ? { leagueAgeCutoff: row.cutoff ?? null } : {}),
    parentNames,
    imageUrl: imageUrl(space, row.logo_path, PROFILE_SIZE),
    locality: servedLocality(locality),
    startsOn: 'starts_on' in row ? calendarDateText(row.starts_on) : null,
    endsOn: 'ends_on' in row ? calendarDateText(row.ends_on) : null,
    timezone: 'timezone' in row ? row.timezone : 'UTC',
    external: 'kind' in row && row.kind === 'external',
    leagueId: 'league_id' in row ? row.league_id : null,
    leaguePictureUrl,
    season,
    datesOverridden: 'dates_overridden' in row && row.dates_overridden
  }
}

export async function discoverGroups(
  db: Kysely<Database>,
  kind: GroupKind,
  query: string,
  space: SpaceSettings,
  allowedIds?: string[],
  limit: number | null = 50
): Promise<PublicGroup[]> {
  const table =
    kind === 'league' ? 'leagues' : kind === 'division' ? 'divisions' : 'teams'
  let lookup = db.selectFrom(table).select('id')
  if (allowedIds != null) {
    if (allowedIds.length === 0) return []
    lookup = lookup.where('id', 'in', allowedIds)
  }
  if (kind === 'team') lookup = lookup.where('merged_into', 'is', null)
  if (query !== '') {
    const pattern = '%' + query.replace(/[\\%_]/g, '\\$&') + '%'
    lookup = lookup.where(eb =>
      eb.or([
        eb('name', 'ilike', pattern),
        ...(kind === 'division'
          ? [
              eb.exists(
                eb
                  .selectFrom('leagues')
                  .select('id')
                  .whereRef('leagues.id', '=', 'divisions.league_id')
                  .where(
                    sql<string>`concat_ws(' ', leagues.locality->>'city', leagues.locality->>'region', leagues.locality->>'country')`,
                    'ilike',
                    pattern
                  )
              )
            ]
          : [
              eb(
                sql<string>`concat_ws(' ', locality->>'city', locality->>'region', locality->>'country')`,
                'ilike',
                pattern
              )
            ])
      ])
    )
  }
  let ordered = (
    kind === 'division'
      ? lookup
          .orderBy('starts_on', ob => ob.desc().nullsLast())
          .orderBy('ends_on', ob => ob.desc().nullsLast())
      : lookup.orderBy('name')
  ).orderBy('id')
  if (limit != null) ordered = ordered.limit(limit)
  const ids = await ordered.execute()
  const groups = await Promise.all(
    ids.map(async row => await publicGroup(db, { kind, id: row.id }, space))
  )
  const needle = query.toLocaleLowerCase()
  const result = groups
    .filter(group =>
      `${group.name} ${group.locality?.city ?? ''} ${group.locality?.region ?? ''} ${group.locality?.country ?? ''}`
        .toLocaleLowerCase()
        .includes(needle)
    )
    .sort((a, b) => {
      const first =
        kind === 'division'
          ? (b.startsOn ?? '').localeCompare(a.startsOn ?? '')
          : a.name.localeCompare(b.name)
      if (first !== 0) return first
      const second =
        kind === 'division' ? (b.endsOn ?? '').localeCompare(a.endsOn ?? '') : 0
      return second !== 0 ? second : a.id.localeCompare(b.id)
    })
  return limit == null ? result : result.slice(0, limit)
}

export async function publicGames(
  db: Kysely<Database>,
  ref: GroupRef,
  actor?: Actor
): Promise<PublicGame[]> {
  let query = db
    .selectFrom('games')
    .innerJoin('teams as home', 'home.id', 'games.home_team_id')
    .innerJoin('teams as away', 'away.id', 'games.away_team_id')
    .leftJoin(
      'teams as withdrawn',
      'withdrawn.id',
      'games.withdrawn_by_team_id'
    )
    .select([
      'games.id',
      'games.home_team_id',
      'home.name as homeName',
      'games.away_team_id',
      'away.name as awayName',
      'games.division_id',
      'games.start_at',
      'games.end_at',
      'games.venue',
      'games.exhibition',
      'games.timezone',
      'home.kind as homeKind',
      'away.kind as awayKind',
      'games.status',
      'games.official_result',
      'games.forfeiting_team_id',
      'games.official_home_score',
      'games.official_away_score',
      'games.cancellation_reason',
      'games.withdrawn_by_team_id',
      'withdrawn.name as withdrawnName'
    ])
    // A final game's official scores are its scores here.
    .select(officialScoreSql('home').as('home_score'))
    .select(officialScoreSql('away').as('away_score'))
    .select(hasScoringEventsSql.as('hasScoringEvents'))
    // Games the Auto-Scheduler took away leave the schedules.
    .where(visibleScheduleGame())
  if (ref.kind === 'team')
    query = query.where(eb =>
      eb.or([
        eb('games.home_team_id', '=', ref.id),
        eb('games.away_team_id', '=', ref.id)
      ])
    )
  // A division's, with its teams' games filed in another division that
  // counts them in it (`listedIn`).
  else if (ref.kind === 'division') query = query.where(listedIn([ref.id]))
  else
    query = query.where(
      'games.division_id',
      'in',
      db.selectFrom('divisions').select('id').where('league_id', '=', ref.id)
    )
  const rows = await query
    .orderBy('games.start_at', 'asc')
    .orderBy('games.id')
    .execute()
  const videoRows =
    rows.length === 0
      ? []
      : await db
          .selectFrom('videos')
          .select(['game_id', sql<number>`count(*)::int`.as('count')])
          .where(
            'game_id',
            'in',
            rows.map(row => row.id)
          )
          .where('hidden', '=', false)
          .where(isRealVideo)
          .groupBy('game_id')
          .execute()
  const counts = new Map(videoRows.map(row => [row.game_id, row.count]))
  const umpiring = await assignedUmpireGames(
    db,
    actor,
    rows.map(row => row.id)
  )
  const published = rows.map(row => ({
    id: row.id,
    isUmpire: umpiring.has(row.id),
    videoCount: counts.get(row.id) ?? 0,
    homeTeam: { id: row.home_team_id, name: row.homeName },
    awayTeam: { id: row.away_team_id, name: row.awayName },
    divisionId: row.division_id,
    startAt: row.start_at.toISOString(),
    endAt: row.end_at?.toISOString() ?? null,
    hasScoringEvents: row.hasScoringEvents,
    isGameLive: gameIsLive({
      startAt: row.start_at.toISOString(),
      endAt: row.end_at?.toISOString(),
      status: row.status,
      hasScoringEvents: row.hasScoringEvents
    }),
    venue: row.venue,
    exhibition: row.exhibition,
    timezone: row.timezone,
    homeTeamExternal: row.homeKind === 'external',
    awayTeamExternal: row.awayKind === 'external',
    status: row.status,
    homeScore: row.home_score,
    awayScore: row.away_score,
    officialResult: officialResultOf(row),
    cancellationReason: row.cancellation_reason,
    withdrawnByTeamId: row.withdrawn_by_team_id,
    withdrawnByTeamName: row.withdrawnName
  }))
  const divisionIds =
    ref.kind !== 'league'
      ? []
      : (
          await db
            .selectFrom('divisions')
            .select('id')
            .where('league_id', '=', ref.id)
            .execute()
        ).map(division => division.id)
  const pending = await pendingSchedule(db, actor, new Date(), {
    publishedGameIds: published.map(game => game.id),
    ...(ref.kind === 'team'
      ? { teamId: ref.id }
      : { divisionIds: ref.kind === 'division' ? [ref.id] : divisionIds })
  })
  const projected = pending
    .filter(
      row =>
        row.existingGameId == null &&
        (ref.kind === 'team'
          ? row.homeTeamId === ref.id || row.awayTeamId === ref.id
          : ref.kind === 'division'
            ? row.hostDivisionIds.includes(ref.id)
            : row.hostDivisionIds.some(id => divisionIds.includes(id)))
    )
    .map(row => ({
      id: row.id,
      videoCount: 0,
      isGameLive: false,
      homeTeam: { id: row.homeTeamId, name: row.homeTeamName },
      awayTeam: { id: row.awayTeamId, name: row.awayTeamName },
      homeTeamExternal: row.homeTeamExternal,
      awayTeamExternal: row.awayTeamExternal,
      divisionId: row.divisionId,
      startAt: row.startAt,
      venue: row.venue,
      exhibition: row.exhibition,
      timezone: row.timezone,
      status: 'scheduled',
      homeScore: null,
      awayScore: null,
      officialResult: null,
      cancellationReason: null,
      withdrawnByTeamId: null,
      withdrawnByTeamName: null,
      pendingApproval: true,
      pendingRequestId: row.pendingRequestId
    }))
  return inListOrder(
    [...annotatePending(published, pending), ...projected],
    'asc'
  )
}

/**
 * `publicGames` a page at a time, over the cursor a schedule pages by.
 *
 * What may be shown is `publicGames`' to say, so each page reads that list
 * whole, as the group's page does, and cuts its rows from it. `counts` take
 * in the whole list, leaving out `when` and `hasVideo`, as a schedule's do.
 */
export async function publicGamesPage(
  db: Kysely<Database>,
  ref: GroupRef,
  actor: Actor | undefined,
  query: ParsedEventList
): Promise<Page<PublicGame>> {
  const group: GroupRef =
    ref.kind === 'team'
      ? { kind: 'team', id: await followMerges(db, ref.id) }
      : ref
  const found = await db
    .selectFrom(group.kind === 'team' ? 'teams' : 'divisions')
    .select('id')
    .where('id', '=', group.id)
    .executeTakeFirst()
  if (found == null) throw notFound()
  const now = new Date()
  const window = eventWindow(query, now)
  const games = await publicGames(db, group, actor)
  const listed = games.filter(game =>
    inSchedule(game, { ...window, hasVideo: query.hasVideo }, now.getTime())
  )
  const { cursor, limit } = query
  return {
    // `paged` always has one.
    ...pageOfHeld(listed, window.order, limit!, cursor),
    anchorId: null,
    counts:
      cursor == null
        ? await listCounts(
            db,
            group.kind === 'team' ? group.id : undefined,
            games,
            'asc',
            now.getTime()
          )
        : null
  }
}

/** A stored `playing_time_rules` column: its whole set, or null for none. */
export const storedPlayingTimeRules = (
  raw: unknown
): PlayingTimeRules | null => (raw == null ? null : asPlayingTimeRules(raw))

type RulesFields =
  | 'playingTimeRules'
  | 'divisionPlayingTimeRules'
  | 'hardHitMph'
  | 'gameRules'
  | 'leagueGameRules'

/** Group detail as served: the rules go only to an administrator. */
export type ServedGroupDetail = Omit<GroupDetail, RulesFields> &
  Partial<Pick<GroupDetail, RulesFields>>

/**
 * The rules of the managing division a team follows: of its managing divisions
 * with rules, the one that starts last, or null when none has any.
 */
export async function managingDivisionRules(
  db: Kysely<Database>,
  teamId: string
): Promise<GroupDetail['divisionPlayingTimeRules']> {
  const division = await db
    .selectFrom('division_team_parents')
    .innerJoin('divisions', 'divisions.id', 'division_team_parents.division_id')
    .select(['divisions.id', 'divisions.name', 'divisions.playing_time_rules'])
    .where('division_team_parents.team_id', '=', teamId)
    .where('divisions.playing_time_rules', 'is not', null)
    .orderBy('divisions.starts_on', 'desc')
    .orderBy('divisions.id')
    .executeTakeFirst()
  return division == null
    ? null
    : {
        division: { id: division.id, name: division.name },
        rules: asPlayingTimeRules(division.playing_time_rules)
      }
}

/**
 * A division's or team's own Playing Time Rules, with a division's hard-hit
 * speed, and for a team the rules of the managing division it follows
 * (`managingDivisionRules`). Only its administrators read these.
 */
async function playingTimeRulesOf(
  db: Kysely<Database>,
  ref: GroupRef
): Promise<Partial<Pick<GroupDetail, RulesFields>>> {
  if (ref.kind === 'league') return {}
  if (ref.kind === 'division') {
    const own = await db
      .selectFrom('divisions')
      .select(['playing_time_rules', 'hard_hit_mph'])
      .where('id', '=', ref.id)
      .executeTakeFirstOrThrow()
    return {
      playingTimeRules: storedPlayingTimeRules(own.playing_time_rules),
      hardHitMph: own.hard_hit_mph
    }
  }
  const own = await db
    .selectFrom('teams')
    .select('playing_time_rules')
    .where('id', '=', ref.id)
    .executeTakeFirstOrThrow()
  return {
    playingTimeRules: storedPlayingTimeRules(own.playing_time_rules),
    divisionPlayingTimeRules: await managingDivisionRules(db, ref.id)
  }
}

/**
 * A division or a league alone, for a page that already has the rest or needs
 * none of it: its group, the league a division is in, and whether the viewer
 * reads its people, each as `groupDetail` has it. Its divisions, teams and
 * games are not read, so its queries do not grow with them.
 */
export async function groupBrief(
  db: Kysely<Database>,
  ref: GroupRef & { kind: 'division' | 'league' },
  space: SpaceSettings,
  actor?: Actor
): Promise<GroupBrief> {
  const group = await publicGroup(db, ref, space)
  return {
    group,
    parents:
      group.leagueId == null
        ? []
        : [
            await publicGroup(db, { kind: 'league', id: group.leagueId }, space)
          ],
    canSeePeople: actor != null && (await seesPeopleOf(db, actor, ref))
  }
}

/**
 * A group's Game Rules: what it resolves to, for everyone, and for an
 * administrator what the group and the league above it store (null for
 * nothing), which Game Rules edits. A team in a league or a division sets
 * none, so it is served neither.
 */
async function gameRulesOf(
  db: Kysely<Database>,
  ref: GroupRef,
  canManage: boolean
): Promise<
  Pick<ServedGroupDetail, 'gameRules' | 'leagueGameRules' | 'resolvedGameRules'>
> {
  const levels = await groupLevels(db, ref)
  const resolvedGameRules = servedGameRules(resolveGameRules(levels))
  const own = levels.find(({ level }) => level === ref.kind)
  if (!canManage || own == null) return { resolvedGameRules }
  const league =
    ref.kind === 'league'
      ? undefined
      : levels.find(({ level }) => level === 'league')
  return {
    gameRules: own.stored,
    leagueGameRules: league?.stored ?? null,
    resolvedGameRules
  }
}

/**
 * A team alone, as `groupBrief`, with the divisions it plays in. Neither its
 * staff nor its games are read, so its queries do not grow with its games.
 */
export async function teamBrief(
  db: Kysely<Database>,
  teamId: string,
  space: SpaceSettings,
  actor?: Actor
): Promise<TeamBrief> {
  const ref = { kind: 'team' as const, id: await followMerges(db, teamId) }
  const group = await publicGroup(db, ref, space)
  const { parents, participating } = await teamGroups(db, ref.id)
  return {
    group,
    parents: await publicGroups(db, parents, space),
    participatingDivisions: await publicGroups(db, participating, space),
    canSeePeople: actor != null && (await seesPeopleOf(db, actor, ref))
  }
}

/** The groups a team belongs to, and the divisions it plays in. */
async function teamGroups(
  db: Kysely<Database>,
  teamId: string
): Promise<{ parents: GroupRef[]; participating: GroupRef[] }> {
  const team = await db
    .selectFrom('teams')
    .select(['league_id'])
    .where('id', '=', teamId)
    .executeTakeFirstOrThrow()
  const owned = await db
    .selectFrom('division_team_parents')
    .select('division_id')
    .where('team_id', '=', teamId)
    .execute()
  const played = await db
    .selectFrom('division_teams')
    .select('division_id')
    .where('team_id', '=', teamId)
    .where('active', '=', true)
    .execute()
  const division = (row: { division_id: string }): GroupRef => ({
    kind: 'division',
    id: row.division_id
  })
  return {
    parents: [
      ...(team.league_id == null
        ? []
        : [{ kind: 'league' as const, id: team.league_id }]),
      ...owned.map(division)
    ],
    participating: played.map(division)
  }
}

/** `refs` as public groups: by kind, the latest divisions first, then by name. */
async function publicGroups(
  db: Kysely<Database>,
  refs: GroupRef[],
  space: SpaceSettings
): Promise<PublicGroup[]> {
  const groups = await Promise.all(
    refs.map(async ref => await publicGroup(db, ref, space))
  )
  return groups.sort((a, b) => {
    if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    const range =
      a.kind === 'division'
        ? (b.startsOn ?? '').localeCompare(a.startsOn ?? '')
        : 0
    if (range !== 0) return range
    const end =
      a.kind === 'division' ? (b.endsOn ?? '').localeCompare(a.endsOn ?? '') : 0
    if (end !== 0) return end
    const name = compareNames(a.name, b.name)
    return name !== 0 ? name : a.id.localeCompare(b.id)
  })
}

export async function groupDetail(
  db: Kysely<Database>,
  ref: GroupRef,
  space: SpaceSettings,
  actor?: Actor
): Promise<ServedGroupDetail> {
  if (ref.kind === 'team')
    ref = { kind: 'team', id: await followMerges(db, ref.id) }
  const group = await publicGroup(db, ref, space)
  const parentRefs: GroupRef[] = []
  const childRefs: GroupRef[] = []
  const participationRefs: GroupRef[] = []
  const competitionRefs: GroupRef[] = []
  const keptRefs: GroupRef[] = []
  const teamDivisions: GroupDetail['teamDivisions'] = []
  let divisionTeams: GroupDetail['divisionTeams'] = []
  let teamsCreated: GroupDetail['teamsCreated'] = []
  if (ref.kind === 'team') {
    const refs = await teamGroups(db, ref.id)
    parentRefs.push(...refs.parents)
    participationRefs.push(...refs.participating)
  } else if (ref.kind === 'division') {
    const division = await db
      .selectFrom('divisions')
      .select('league_id')
      .where('id', '=', ref.id)
      .executeTakeFirstOrThrow()
    if (division.league_id != null)
      parentRefs.push({ kind: 'league', id: division.league_id })
    for (const row of await db
      .selectFrom('division_team_parents')
      .select('team_id')
      .where('division_id', '=', ref.id)
      .execute())
      childRefs.push({ kind: 'team', id: row.team_id })
    for (const row of await db
      .selectFrom('division_teams')
      .select('team_id')
      .where('division_id', '=', ref.id)
      .where('active', '=', true)
      .execute())
      competitionRefs.push({ kind: 'team', id: row.team_id })
  } else {
    for (const row of await db
      .selectFrom('divisions')
      .select('id')
      .where('league_id', '=', ref.id)
      .execute())
      childRefs.push({ kind: 'division', id: row.id })
    const createdOn = new Map<string, string>()
    for (const row of await db
      .selectFrom('teams')
      .select(['id', 'created_at'])
      .where('league_id', '=', ref.id)
      .where('merged_into', 'is', null)
      .execute()) {
      childRefs.push({ kind: 'team', id: row.id })
      createdOn.set(row.id, row.created_at.toISOString().slice(0, 10))
    }
    for (const row of await db
      .selectFrom('teams')
      .select(['id', 'created_at'])
      .where('custodian_type', '=', 'league')
      .where('custodian_id', '=', ref.id)
      .where('merged_into', 'is', null)
      .execute()) {
      keptRefs.push({ kind: 'team', id: row.id })
      createdOn.set(row.id, row.created_at.toISOString().slice(0, 10))
    }
    teamsCreated = [...createdOn].map(([teamId, day]) => ({
      teamId,
      createdOn: day
    }))
    // How many teams play in each of its divisions, another league's teams
    // too, as a season's divisions are counted (`seasonDivisions`).
    divisionTeams = await db
      .selectFrom('division_teams')
      .innerJoin('divisions', 'divisions.id', 'division_teams.division_id')
      .select('division_teams.division_id as divisionId')
      .select(sql<number>`count(*)::int`.as('teams'))
      .where('divisions.league_id', '=', ref.id)
      .where('division_teams.active', '=', true)
      .groupBy('division_teams.division_id')
      .orderBy('division_teams.division_id')
      .execute()
    // The league's divisions each of its teams belongs to, as a parent or as
    // a competitor, so a team's card can link to every one of them.
    const teamIds = [...childRefs, ...keptRefs]
      .filter(child => child.kind === 'team')
      .map(child => child.id)
    if (teamIds.length > 0) {
      const memberships = await db
        .selectFrom('division_teams')
        .innerJoin('divisions', 'divisions.id', 'division_teams.division_id')
        .select([
          'division_teams.team_id as teamId',
          'divisions.id as divisionId'
        ])
        .where('divisions.league_id', '=', ref.id)
        .where('division_teams.active', '=', true)
        .where('division_teams.team_id', 'in', teamIds)
        .union(
          db
            .selectFrom('division_team_parents')
            .innerJoin(
              'divisions',
              'divisions.id',
              'division_team_parents.division_id'
            )
            .select([
              'division_team_parents.team_id as teamId',
              'divisions.id as divisionId'
            ])
            .where('divisions.league_id', '=', ref.id)
            .where('division_team_parents.team_id', 'in', teamIds)
        )
        .execute()
      for (const teamId of teamIds) {
        const divisionIds = [
          ...new Set(
            memberships
              .filter(row => row.teamId === teamId)
              .map(row => row.divisionId)
          )
        ].sort()
        if (divisionIds.length > 0) teamDivisions.push({ teamId, divisionIds })
      }
    }
  }
  let custodian: PublicGroup | null = null
  if (group.external) {
    const held = await db
      .selectFrom('teams')
      .select(['custodian_type', 'custodian_id'])
      .where('id', '=', ref.id)
      .executeTakeFirstOrThrow()
    if (held.custodian_type != null && held.custodian_id != null)
      custodian = await publicGroup(
        db,
        { kind: held.custodian_type, id: held.custodian_id },
        space
      )
  }
  const staff: GroupDetail['staff'] = []
  if (ref.kind === 'team') {
    // The roles each was given, never the ones implied: an administrator is
    // listed as admin alone, a scorekeeper as scorekeeper alone.
    const headCoach = await teamHeadCoach(db, ref.id)
    const given = await givenRoleLevelsOnTeam(db, ref.id)
    const ids = [...given.keys()]
    const users =
      ids.length === 0
        ? []
        : await db
            .selectFrom('users')
            .select([
              'id',
              'first_name',
              'last_name',
              'display_name',
              'onboarding_step',
              'avatar_path'
            ])
            .where('id', 'in', ids)
            .execute()
    for (const user of users) {
      const held = given.get(user.id)!
      const roles = [...held.keys()]
      const placing = roles[0]
      const level = held.get(placing)
      const unnamed = user.onboarding_step === 'name'
      // Somebody who has not named themselves yet is named by nothing.
      const name = unnamed
        ? 'Staff member'
        : publicStaffName({
            firstName: user.first_name,
            lastName: user.last_name,
            displayName: user.display_name
          })
      staff.push({
        ...(headCoach?.userId === user.id ? { isHeadCoach: true } : {}),
        userId: user.id,
        name,
        roles,
        inheritedFrom:
          level === 'division' || level === 'league'
            ? { level, role: placing }
            : null,
        avatarUrl: imageUrl(space, user.avatar_path, PROFILE_SIZE)
      })
    }
  }
  const load = async (refs: GroupRef[]): Promise<PublicGroup[]> =>
    await publicGroups(db, refs, space)
  const visible =
    actor == null ? null : await visibleScopes(db, actor.userId, actor.isAdmin)
  const privacy = await loadPlayerNamePrivacy(db, ref)
  const canViewPrivate =
    visible != null &&
    (visible.isAdmin ||
      (ref.kind === 'team' ? visible.teamIds : visible.divisionIds).has(ref.id))
  // Anybody signed in who is not a member reads a team in the non-member
  // view; a division or league page is the same for everybody.
  const nonMemberView =
    ref.kind === 'team' &&
    visible != null &&
    (await nonMemberTeam(db, actor, visible, ref.id))
  // Adding a league division to a season, or taking it out, is its league's
  // administrators' (`PUT /groups/division/:id` `seasonId`), and they manage
  // the division too: one read of the viewer's roles answers both.
  const { canManage, canChangeSeason } =
    actor == null || actor.apiTokenId != null
      ? { canManage: false, canChangeSeason: false }
      : ref.kind === 'division'
        ? await administersDivision(db, actor, ref.id, group.leagueId)
        : {
            canManage: await canAdminister(db, actor, ref),
            canChangeSeason: false
          }
  return {
    group,
    canViewPrivate,
    nonMemberView,
    parents: await load(parentRefs),
    children: await load(childRefs),
    participatingDivisions: await load(participationRefs),
    competingTeams: await load(competitionRefs),
    keptTeams: await load(keptRefs),
    teamDivisions,
    divisionTeams,
    teamsCreated,
    staff,
    custodian,
    games: await publicGames(db, ref, actor),
    playerNamePrivacy: privacy.stored,
    playerNamePrivacyFormat: privacy.format,
    playerNamePrivacyInheritedFrom: privacy.inheritedFrom,
    ...(canManage ? await playingTimeRulesOf(db, ref) : {}),
    ...(await gameRulesOf(db, ref, canManage)),
    canManage,
    canManagePeople:
      actor == null || actor.apiTokenId != null
        ? false
        : await canManagePeople(db, actor, ref),
    canSeePeople: actor == null ? false : await seesPeopleOf(db, actor, ref),
    canManageRoster:
      ref.kind === 'team' &&
      actor != null &&
      actor.apiTokenId == null &&
      canManageRoster(
        await roleScopes(db, actor.userId, actor.isAdmin),
        ref.id
      ),
    canChangeSeason
  }
}
