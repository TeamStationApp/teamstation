import { Router } from 'express'
import { type Kysely, sql } from 'kysely'

import type { DivisionGame, ListCounts, Page } from '../../common/api'
import { badRequest, notFound, unauthorized } from '../../common/errors'
import { nextGameIndex } from '../../common/nextGame'
import type { OfficialResult } from '../../common/officialResult'
import {
  type AdminScopes,
  canSeeTeam,
  visibleGamesWhere,
  type VisibleScopes,
  visibleScopes
} from '../access'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { isRealVideo } from '../db/realVideos'
import { teamEventSchedule } from '../events/eventInfo'
import type { SchedulePageAsk } from '../events/eventListQuery'
import { gameIsLive } from '../games/gameLive'
import {
  doubleForfeitSql,
  officialResultOf,
  officialScoreSql
} from '../games/officialResult'
import { hasScoringEventsSql } from '../games/scoringActivity'
import { leaguePictures } from '../groups/leaguePictures'
import { imageUrl } from '../media/imageUrls'
import type { MediaContext } from '../media/mediaContext'
import {
  posterSecond,
  postersFor,
  posterUrl,
  warmPosters
} from '../media/posters'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { annotatePending, pendingSchedule } from '../schedule/pendingProjection'
import {
  firstPage,
  pageAround,
  pageFromCursor,
  pastCursor,
  readingOrder,
  type ScheduleCursor
} from '../schedule/scheduleCursor'
import { scheduleRights } from '../schedule/scheduleGames'
import { visibleScheduleGame } from '../schedule/visibleGames'
import { listedIn, statDivision } from '../seasons/crossDivision'
import {
  divisionParticipantCounts,
  divisionParticipants
} from '../stats/divisionTeams'
import { teamRecords } from '../stats/records'
import { assignedUmpireGames } from '../umpires/presence'
import { byVenueSql } from '../venues/mainFields'

/**
 * Divisions, and what is in one.
 *
 * Home leads with divisions because that is what most people have: PeerTube's
 * channel allow-list gave many of them a division and no team at all, and a
 * team-first screen would show them nothing.
 *
 * The division team list combines active competition members and committed game
 * participants, including placeholders, without creating management links.
 *
 * `GET /divisions?team=…` narrows the list to the divisions those teams play in.
 * Asked that way, a division the caller may schedule games in counts as one
 * they may see, so a team's administrator can read the divisions their team
 * plays in even when nobody has opened them to spectators.
 */
export function divisionRoutes(
  db: Kysely<Database>,
  media: MediaContext
): Router {
  const router = Router()

  router.get(
    '/divisions',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      const teamIds = valuesAsked(req.query.team, 'team')

      // Asked by team, a division the caller may schedule in is one they may
      // see; otherwise the list is exactly the divisions opened to them.
      const visible = scopes.isAdmin
        ? undefined
        : teamIds == null
          ? scopes.divisionIds
          : new Set([
              ...scopes.divisionIds,
              ...(await schedulableDivisionIds(db, actor.userId, actor.isAdmin))
            ])

      // Its season by a join in the same read: this list takes no
      // transaction.
      let query = db
        .selectFrom('divisions')
        .leftJoin('seasons', 'seasons.id', 'divisions.season_id')
        .select([
          'divisions.id',
          'divisions.league_id',
          'divisions.name',
          'divisions.year',
          'divisions.term',
          'divisions.age_group',
          'divisions.logo_path',
          'seasons.id as seasonId',
          'seasons.name as seasonName'
        ])
        .select([
          sql<string | null>`to_char(divisions.starts_on, 'YYYY-MM-DD')`.as(
            'startsOn'
          ),
          sql<string | null>`to_char(divisions.ends_on, 'YYYY-MM-DD')`.as(
            'endsOn'
          )
        ])
        .orderBy('divisions.starts_on', ob => ob.desc().nullsLast())
        .orderBy('divisions.ends_on', ob => ob.desc().nullsLast())
        .orderBy('divisions.id')
      if (visible != null)
        query = query.where('divisions.id', 'in', [...visible])
      if (teamIds != null) {
        query = query.where('divisions.id', 'in', eb =>
          eb
            .selectFrom('division_teams')
            .select('division_teams.division_id')
            .where('division_teams.active', '=', true)
            .where('division_teams.team_id', 'in', teamIds)
        )
      }
      const divisions = visible?.size === 0 ? [] : await query.execute()

      // The counts a person actually wants on a card: how much is in here,
      // and is any of it watchable.
      const ids = divisions.map(division => division.id)
      const counts = new Map<
        string,
        { teams: number; games: number; videos: number }
      >()
      for (const id of ids) counts.set(id, { teams: 0, games: 0, videos: 0 })

      if (ids.length > 0) {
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
          const held =
            row.divisionId == null ? undefined : counts.get(row.divisionId)
          if (held == null) continue
          held.games += 1
          held.videos += Number(row.videoCount)
        }
      }

      const leagueLogos = await leaguePictures(
        db,
        media.space,
        divisions.map(division => division.league_id)
      )
      res.json(
        divisions.map(division => ({
          id: division.id,
          leagueId: division.league_id,
          name: division.name,
          year: division.year,
          term: division.term,
          ageGroup: division.age_group,
          // The days the division runs, `YYYY-MM-DD`, which is how a game with
          // no `divisionId` is placed in one.
          startsOn: division.startsOn,
          endsOn: division.endsOn,
          logoUrl: imageUrl(media.space, division.logo_path),
          leaguePictureUrl:
            division.league_id == null
              ? null
              : (leagueLogos.get(division.league_id) ?? null),
          season:
            division.seasonId == null || division.seasonName == null
              ? null
              : { id: division.seasonId, name: division.seasonName },
          ...(counts.get(division.id) ?? { teams: 0, games: 0, videos: 0 })
        }))
      )
    })
  )

  router.get(
    '/divisions/:divisionId/teams',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const divisionId = pathParam(req.params.divisionId)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      if (!scopes.isAdmin && !scopes.divisionIds.has(divisionId))
        throw notFound()

      const { teams } = await divisionParticipants(db, divisionId)

      // A record and a signed logo URL, the same as `/teams` gives. Without
      // the URL the app correctly falls back to initials — it never builds an
      // image address itself — so the logos simply never appeared here.
      const records = await teamRecords(db, { divisionId })

      res.json(
        teams.map(
          ({ activeMember, parentMember, playsInDivision, ...team }) => {
            const record = records.find(row => row.teamId === team.id)
            return {
              ...team,
              canViewPrivate: canSeeTeam(scopes, team.id),
              logoUrl: imageUrl(media.space, team.logoPath),
              record:
                record == null || record.w + record.l + record.t === 0
                  ? null
                  : {
                      w: record.w,
                      l: record.l,
                      t: record.t,
                      divisionName: null
                    }
            }
          }
        )
      )
    })
  )

  return router
}

/**
 * The divisions a person may schedule games in: those they administer, a
 * league's included, and every division a team they administer plays in.
 */
export async function schedulableDivisionIds(
  db: Kysely<Database>,
  userId: string,
  isAdmin: boolean
): Promise<Set<string>> {
  const rights = await scheduleRights(db, userId, isAdmin)
  const out = new Set(rights.divisionIds)
  if (rights.teamAdminIds.size > 0) {
    const played = await db
      .selectFrom('division_teams')
      .select('division_id')
      .where('team_id', 'in', [...rights.teamAdminIds])
      .where('active', '=', true)
      .execute()
    for (const row of played) out.add(row.division_id)
  }
  return out
}

function pathParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}

function toIso(value: Date | string | null): string | null {
  if (value == null) return null
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString()
}

/** A schedule row plus the logo paths the event list turns into URLs. */
/**
 * A game as the schedule query reads it: the logos are still paths here, and
 * `GET /events` signs them into the `homeLogoUrl`/`awayLogoUrl` it answers
 * with.
 */
export interface ScheduleRow extends Omit<
  DivisionGame,
  'homeLogoUrl' | 'awayLogoUrl' | 'officialResult'
> {
  homeLogoPath: string | null
  awayLogoPath: string | null
  /** A final game's official result; rows that are not games carry none. */
  officialResult?: OfficialResult | null
}

export interface ScheduleFilter {
  gameIds?: string[]
  actor?: Actor
  /** Public game previews never include private titled team events. */
  gamesOnly?: boolean
  publishedOnly?: boolean
  teamId?: string
  divisionIds?: string[]
  /** Games `canSeeGame` lets that person see. */
  visible?: VisibleScopes
  /**
   * Games this account may score. A site admin is unfiltered. Somebody who
   * runs no team gets an empty list.
   */
  run?: AdminScopes
  /**
   * Games this account may film. A site admin is unfiltered. Somebody who
   * films no team gets an empty list.
   */
  film?: { teamIds: Set<string>; isAdmin: boolean }
  externalIds?: string[]
  played?: boolean
  limit?: number
  omitCancelled?: boolean
  since?: Date
  until?: Date
  untilInclusive?: boolean
  /** No score yet, and the start is still ahead. */
  upcoming?: boolean
  /** The complement of `upcoming`, including a game with no start. */
  past?: boolean
  /** The start is still ahead, whether or not it has a score. */
  future?: boolean
  now?: Date
  order?: 'asc' | 'desc'
  /** Only games with a video that is real and not hidden. */
  hasVideo?: boolean
  /** Rows past this place in `order`. `limit` then counts from it. */
  page?: { cursor?: ScheduleCursor }
}

/** What a list's filter and its `counts` read of a row. */
type ListedRow = Pick<
  ScheduleRow,
  | 'id'
  | 'startAt'
  | 'homeScore'
  | 'awayScore'
  | 'status'
  | 'videoCount'
  | 'divisionId'
  | 'officialResult'
>

/**
 * Whether a row belongs to the list. The games query asks the same in SQL;
 * this is what proposals, team events and a public list answer to.
 */
export function inSchedule(
  row: ListedRow,
  filter: ScheduleFilter,
  nowMs: number
): boolean {
  const when = row.startAt == null ? null : Date.parse(row.startAt)
  if (filter.played === true && row.homeScore == null) return false
  // An official result entered ahead of its game's start is not played
  // until that start, as the games query asks.
  if (
    filter.played === true &&
    row.officialResult != null &&
    when != null &&
    when > nowMs
  )
    return false
  if (filter.omitCancelled === true && row.status === 'cancelled') return false
  if (filter.since != null && (when == null || when < filter.since.getTime()))
    return false
  if (
    filter.until != null &&
    (when == null ||
      (filter.untilInclusive === true
        ? when > filter.until.getTime()
        : when >= filter.until.getTime()))
  )
    return false
  if (
    (filter.future === true || filter.upcoming === true) &&
    (when == null || when <= nowMs)
  )
    return false
  if (filter.upcoming === true && row.awayScore != null) return false
  if (
    filter.past === true &&
    when != null &&
    when > nowMs &&
    row.awayScore == null
  )
    return false
  if (filter.hasVideo === true && row.videoCount === 0) return false
  const cursor = filter.page?.cursor
  return cursor == null || pastCursor(row, cursor)
}

/**
 * Games in the shape a schedule shows them: both teams, the score, how many
 * videos and whether one is live, and a poster. Each game carries the
 * external ids it has. Every filter given narrows the list. `GET /events`
 * is the route that asks.
 */
export async function scheduleOf(
  db: Kysely<Database>,
  media: MediaContext,
  filter: ScheduleFilter
): Promise<ScheduleRow[]> {
  if (filter.gameIds?.length === 0) return []
  const effectiveNow = filter.now ?? new Date()
  const teamScope = filter.run ?? filter.film
  if (teamScope != null && !teamScope.isAdmin && teamScope.teamIds.size === 0) {
    return []
  }
  let query = db
    .selectFrom('games')
    .innerJoin('teams as home', 'home.id', 'games.home_team_id')
    .innerJoin('teams as away', 'away.id', 'games.away_team_id')
    .leftJoin(
      'teams as withdrawn',
      'withdrawn.id',
      'games.withdrawn_by_team_id'
    )
    .leftJoin('videos', join =>
      join
        .onRef('videos.game_id', '=', 'games.id')
        .on('videos.hidden', '=', false)
        .on(isRealVideo)
    )
    // A game the Auto-Scheduler took away when it rescheduled leaves the
    // schedules; a rainout or a withdrawal stays on them, canceled.
    .where(visibleScheduleGame())
    .select([
      'games.id as id',
      'games.home_team_id as homeTeamId',
      'games.away_team_id as awayTeamId',
      'home.name as homeTeamName',
      'away.name as awayTeamName',
      // So the app can tell a real team from a one-off opponent.
      'home.kind as homeTeamKind',
      'away.kind as awayTeamKind',
      'games.division_id as divisionId',
      'games.start_at as startAt',
      'games.venue as venue',
      'games.end_at as endAt',
      'games.address as address',
      'games.notes as notes',
      'games.arrival_time_delta as arrivalTimeDelta',
      'games.latitude as latitude',
      'games.longitude as longitude',
      'games.exhibition as exhibition',
      'games.timezone as timezone',
      'games.cancellation_reason as cancellationReason',
      'games.withdrawn_by_team_id as withdrawnByTeamId',
      'withdrawn.name as withdrawnByTeamName',
      'games.status as status',
      'games.ingest_status as ingestStatus',
      'games.official_result',
      'games.forfeiting_team_id',
      'games.official_home_score',
      'games.official_away_score',
      doubleForfeitSql.as('double_forfeit'),
      'home.logo_path as homeLogoPath',
      'away.logo_path as awayLogoPath'
    ])
    // A final game's official scores are its scores here.
    .select(officialScoreSql('home').as('homeScore'))
    .select(officialScoreSql('away').as('awayScore'))
    .select(eb => eb.fn.count<number>('videos.id').as('videoCount'))
    .select(hasScoringEventsSql.as('hasScoringEvents'))
    // The longest video of the game: on a multi-camera game that is the
    // full broadcast rather than whichever clip happens to sort first.
    .select(eb => eb.fn.max('videos.duration_sec').as('durationSec'))
    // Whether any of its videos is arriving now. The same join already
    // being made for the count, so a live game costs nothing to spot.
    .select(eb =>
      eb.fn
        .max(eb.case().when('videos.status', '=', 'live').then(1).else(0).end())
        .as('liveNow')
    )
    .groupBy([
      'games.id',
      'withdrawn.name',
      'home.name',
      'away.name',
      'home.kind',
      'away.kind',
      'home.logo_path',
      'away.logo_path'
    ])

  if (filter.gameIds != null)
    query = query.where('games.id', 'in', filter.gameIds)
  if (filter.teamId != null) {
    const teamId = filter.teamId
    query = query.where(eb =>
      eb.or([
        eb('games.home_team_id', '=', teamId),
        eb('games.away_team_id', '=', teamId)
      ])
    )
  }
  // A division's games, and its teams' games filed in another division
  // that counts them in it (`listedIn`).
  if (filter.divisionIds != null) {
    query = query.where(listedIn(filter.divisionIds))
  }
  const visible =
    filter.visible == null ? undefined : visibleGamesWhere(filter.visible)
  if (visible != null) query = query.where(visible)
  if (filter.played === true) {
    // An official result counts as played once its game has started: one
    // entered ahead of its start would otherwise be the newest game played.
    query = query
      .where(officialScoreSql('home'), 'is not', null)
      .where(eb =>
        eb.or([
          eb('games.official_result', 'is', null),
          eb('games.start_at', 'is', null),
          eb('games.start_at', '<=', effectiveNow)
        ])
      )
  }
  if (filter.omitCancelled === true) {
    query = query.where('games.status', '<>', 'cancelled')
  }
  if (teamScope != null && !teamScope.isAdmin) {
    const teamIds = [...teamScope.teamIds]
    query = query.where(eb =>
      eb.or([
        eb('games.home_team_id', 'in', teamIds),
        eb('games.away_team_id', 'in', teamIds)
      ])
    )
  }
  if (filter.since != null) {
    query = query.where('games.start_at', '>=', filter.since)
  }
  if (filter.until != null) {
    query = query.where(
      'games.start_at',
      filter.untilInclusive === true ? '<=' : '<',
      filter.until
    )
  }
  if (filter.future === true) {
    query = query.where('games.start_at', '>', effectiveNow)
  }
  if (filter.upcoming === true) {
    query = query
      .where('games.start_at', '>', effectiveNow)
      .where(officialScoreSql('away'), 'is', null)
  }
  if (filter.past === true) {
    const now = effectiveNow
    query = query.where(eb =>
      eb.or([
        eb('games.start_at', 'is', null),
        eb('games.start_at', '<=', now),
        eb(officialScoreSql('away'), 'is not', null)
      ])
    )
  }
  if (filter.hasVideo === true) {
    query = query.having(eb => eb.fn.count('videos.id'), '>', 0)
  }
  // JavaScript sees a start to the millisecond, and a cursor holds what it
  // sees, so a page reads starts the same way.
  const start =
    filter.page?.cursor == null
      ? sql<Date>`games.start_at`
      : sql<Date>`date_trunc('milliseconds', games.start_at)`
  if (filter.page?.cursor != null) {
    const { startAt, id } = filter.page.cursor
    const at = new Date(startAt)
    const past = sql.raw(filter.order === 'asc' ? '>' : '<')
    query = query.where(
      sql<boolean>`(${start}, games.id collate "C") ${past} (${at}::timestamptz, ${id}::text collate "C")`
    )
    // The same bound on the start as stored, which an index on it can read:
    // a start that reads as the cursor's millisecond or later is at or after
    // it, and one that reads as that millisecond or earlier is before the
    // next.
    query =
      filter.order === 'asc'
        ? query.where('games.start_at', '>=', at)
        : query.where('games.start_at', '<', new Date(at.getTime() + 1))
  }
  // Newest first, unless the caller is looking forward.
  query = query
    .orderBy(start, filter.order ?? 'desc')
    // Match JavaScript's ID byte ordering regardless of the database locale.
    .orderBy(sql<string>`games.id collate "C"`, filter.order ?? 'desc')
  if (filter.externalIds != null) {
    const externalIds = filter.externalIds
    query = query.where(eb =>
      eb.exists(
        eb
          .selectFrom('external_ids')
          .select('external_ids.id')
          .where('external_ids.entity_type', '=', 'game')
          .whereRef('external_ids.entity_id', '=', 'games.id')
          .where('external_ids.external_id', 'in', externalIds)
      )
    )
  }
  // Only the first N published rows can occur in the first N of the combined list.
  if (filter.limit != null) query = query.limit(filter.limit)
  const games = await query
    .select(eb =>
      eb
        .selectFrom('external_ids')
        .select(
          sql<
            string[]
          >`coalesce(array_agg(external_ids.external_id order by external_ids.external_id), '{}')`.as(
            'ids'
          )
        )
        .where('external_ids.entity_type', '=', 'game')
        .whereRef('external_ids.entity_id', '=', 'games.id')
        .as('externalIds')
    )
    .execute()

  const posters = await postersFor(
    db,
    games.map(game => game.id)
  )
  const now = Date.now()
  const umpiring = await assignedUmpireGames(
    db,
    filter.actor,
    games.map(g => g.id)
  )

  const answer = games.map((game): ScheduleRow => {
    const poster = posters.get(game.id)
    return {
      id: game.id,
      isUmpire: umpiring.has(game.id),
      homeLogoPath: game.homeLogoPath,
      awayLogoPath: game.awayLogoPath,
      homeTeamId: game.homeTeamId,
      awayTeamId: game.awayTeamId,
      homeTeamName: game.homeTeamName,
      awayTeamName: game.awayTeamName,
      homeTeamExternal: game.homeTeamKind === 'external',
      awayTeamExternal: game.awayTeamKind === 'external',
      divisionId: game.divisionId,
      startAt: toIso(game.startAt),
      venue: game.venue,
      endAt: toIso(game.endAt),
      hasScoringEvents: game.hasScoringEvents,
      isGameLive: gameIsLive(
        {
          startAt: toIso(game.startAt),
          endAt: toIso(game.endAt),
          status: game.status,
          hasScoringEvents: game.hasScoringEvents
        },
        now
      ),
      address: game.address,
      notes: game.notes,
      arrivalTimeDelta: game.arrivalTimeDelta,
      eventType: 'game',
      latitude: game.latitude,
      longitude: game.longitude,
      exhibition: game.exhibition,
      timezone: game.timezone,
      cancellationReason: game.cancellationReason,
      withdrawnByTeamId: game.withdrawnByTeamId,
      withdrawnByTeamName: game.withdrawnByTeamName,
      pendingApproval: false,
      pendingRequestId: null,
      status: game.status,
      homeScore: game.homeScore,
      awayScore: game.awayScore,
      officialResult: officialResultOf(game),
      ingestStatus: game.ingestStatus,
      videoCount: Number(game.videoCount),
      durationSec: game.durationSec == null ? null : Number(game.durationSec),
      posterUrl:
        poster == null
          ? null
          : posterUrl(
              media,
              poster.videoId,
              posterSecond(poster.durationSec),
              now
            ),
      isLive: Number(game.liveNow) === 1,
      externalIds: game.externalIds ?? []
    }
  })

  // Not waited for. The first person to open a list starts the work and sees
  // plain plates; everybody after sees pictures.
  warmPosters(media, [...posters.values()]).catch(() => undefined)
  const pending = await pendingSchedule(db, filter.actor, effectiveNow, {
    publishedGameIds: answer.map(game => game.id),
    teamId: filter.teamId,
    divisionIds: filter.divisionIds,
    visible: filter.visible,
    includeNew:
      teamScope == null &&
      filter.externalIds == null &&
      filter.publishedOnly !== true
  })
  const projected: ScheduleRow[] =
    teamScope != null ||
    filter.externalIds != null ||
    filter.publishedOnly === true
      ? []
      : pending
          .filter(row => row.existingGameId == null)
          .filter(
            row =>
              filter.divisionIds == null ||
              filter.divisionIds.some(id => row.hostDivisionIds.includes(id))
          )
          .filter(
            row =>
              filter.teamId == null ||
              row.homeTeamId === filter.teamId ||
              row.awayTeamId === filter.teamId
          )
          .filter(
            row =>
              filter.visible == null ||
              filter.visible.isAdmin ||
              [row.homeTeamId, row.awayTeamId].some(
                id => filter.visible?.teamIds.has(id) === true
              ) ||
              row.hostDivisionIds.some(
                id => filter.visible?.divisionIds.has(id) === true
              )
          )
          .map(
            ({ existingGameId, affectedTeamIds, hostDivisionIds, ...row }) => ({
              ...row,
              // A proposal is always for a game.
              eventType: 'game',
              isGameLive: false,
              pendingApproval: true,
              status: 'scheduled',
              cancellationReason: null,
              withdrawnByTeamId: null,
              withdrawnByTeamName: null,
              homeScore: null,
              awayScore: null,
              ingestStatus: 'none',
              videoCount: 0,
              durationSec: null,
              posterUrl: null,
              isLive: false,
              externalIds: []
            })
          )
  const nonGames: ScheduleRow[] = []
  if (
    filter.gamesOnly !== true &&
    teamScope == null &&
    filter.played !== true &&
    filter.externalIds == null &&
    filter.publishedOnly !== true &&
    (filter.divisionIds == null || filter.divisionIds.length > 0) &&
    (filter.visible == null ||
      filter.visible.isAdmin ||
      filter.visible.teamIds.size > 0)
  ) {
    let eventQuery = db
      .selectFrom('team_events')
      .innerJoin('teams', 'teams.id', 'team_events.team_id')
      .leftJoin('venue_fields', 'venue_fields.id', 'team_events.field_id')
      // On its venue's only Main field, the venue alone names a practice's
      // place, so the list gets no field name.
      .select(
        sql<
          string | null
        >`case when ${byVenueSql('venue_fields')} then null else venue_fields.name end`.as(
          'fieldName'
        )
      )
      .selectAll('team_events')
      .select(['teams.name as teamName', 'teams.logo_path as logoPath'])
    if (filter.teamId != null)
      eventQuery = eventQuery.where('team_events.team_id', '=', filter.teamId)
    const divisionIds = filter.divisionIds
    if (divisionIds != null)
      eventQuery = eventQuery.where(eb =>
        eb.or([
          eb('team_events.division_id', 'in', divisionIds),
          eb.and([
            eb('team_events.division_id', 'is', null),
            eb(
              'team_events.team_id',
              'in',
              eb
                .selectFrom('division_teams')
                .select('team_id')
                .where('active', '=', true)
                .where('division_id', 'in', divisionIds)
            )
          ])
        ])
      )
    if (filter.visible != null && !filter.visible.isAdmin)
      eventQuery = eventQuery.where('team_events.team_id', 'in', [
        ...filter.visible.teamIds
      ])
    for (const row of await eventQuery.execute())
      nonGames.push(
        teamEventSchedule(row, row.teamName, row.logoPath, row.fieldName)
      )
  }
  const nowMs = effectiveNow.getTime()
  let combined = [
    ...annotatePending(answer, pending),
    ...projected,
    ...nonGames
  ].filter(row => inSchedule(row, filter, nowMs))
  combined.sort((a, b) => {
    const order = filter.order === 'asc' ? 1 : -1
    if (a.startAt == null || b.startAt == null) {
      if (a.startAt !== b.startAt) return (a.startAt == null ? 1 : -1) * order
    }
    const date =
      a.startAt == null || b.startAt == null
        ? 0
        : Date.parse(a.startAt) - Date.parse(b.startAt)
    const id = a.id === b.id ? 0 : a.id < b.id ? -1 : 1
    return (date !== 0 ? date : id) * order
  })
  if (filter.limit != null) combined = combined.slice(0, filter.limit)
  return combined
}

/**
 * A team's list names the division the team counts its newest game in
 * (`statDivision`), not the one the game is filed in: a game filed in the
 * opponent's division of the season is the team's own division's, and its
 * stats and standings are read there.
 */
async function teamCounts(
  db: Kysely<Database>,
  filter: ScheduleFilter,
  counts: ListCounts
): Promise<ListCounts> {
  const filed = counts.newestDivisionId
  if (filter.teamId == null || filed == null) return counts
  const { counted } = await db
    .selectNoFrom(
      statDivision(sql.val(filter.teamId), sql.val(filed)).as('counted')
    )
    .executeTakeFirstOrThrow()
  return { ...counts, newestDivisionId: counted ?? filed }
}

/** What a paged list's first page says of the whole list, read in `order`. */
export function listCounts(
  rows: ListedRow[],
  order: 'asc' | 'desc',
  nowMs: number
): ListCounts {
  const hasDivision = (row: ListedRow): boolean => row.divisionId != null
  const newest =
    order === 'desc' ? rows.find(hasDivision) : rows.findLast(hasDivision)
  return {
    total: rows.length,
    upcoming: rows.filter(row => inSchedule(row, { upcoming: true }, nowMs))
      .length,
    withVideo: rows.filter(row => row.videoCount > 0).length,
    videos: rows.reduce((total, row) => total + row.videoCount, 0),
    newestDivisionId: newest?.divisionId ?? null
  }
}

/**
 * One page of `scheduleOf`.
 *
 * A cursor's page costs only its own rows. A first page holds `counts`, and
 * `around` a rule that can land on a practice, so it reads the merged list of
 * the whole filter, leaving out `when` and `hasVideo`, as an unpaged read
 * does, and cuts the page from that.
 */
export async function schedulePage(
  db: Kysely<Database>,
  media: MediaContext,
  filter: ScheduleFilter,
  ask: SchedulePageAsk
): Promise<Page<ScheduleRow>> {
  const { cursor, limit } = ask
  const order = filter.order ?? 'desc'
  if (cursor != null) {
    const rows = await scheduleOf(db, media, {
      ...filter,
      order: readingOrder(cursor),
      limit: limit + 1,
      page: { cursor }
    })
    return {
      ...pageFromCursor(rows, limit, cursor),
      anchorId: null,
      counts: null
    }
  }
  const nowMs = (filter.now ?? new Date()).getTime()
  const whole = await scheduleOf(db, media, {
    ...filter,
    ...ask.whole,
    order,
    hasVideo: false,
    limit: undefined
  })
  const listed = whole.filter(row => inSchedule(row, filter, nowMs))
  const counts = await teamCounts(db, filter, listCounts(whole, order, nowMs))
  if (!ask.around) {
    return { ...firstPage(listed, limit, order), anchorId: null, counts }
  }
  const index = nextGameIndex(listed, nowMs)
  return {
    ...pageAround(listed, Math.max(index, 0), limit),
    anchorId: listed[index]?.id ?? null,
    counts
  }
}

/**
 * A repeatable query parameter: undefined when it is not asked for, and
 * otherwise every value, each a non-empty string.
 */
export function valuesAsked(
  asked: unknown,
  name: string
): string[] | undefined {
  if (asked === undefined) return undefined
  const values = Array.isArray(asked) ? asked : [asked]
  if (values.some(value => typeof value !== 'string' || value === '')) {
    throw badRequest(`${name} must be a non-empty string`)
  }
  return values as string[]
}

/**
 * `valuesAsked`, each one of `allowed`: a value it does not take answers 400
 * naming it.
 */
export function valuesAmong<T extends string>(
  asked: unknown,
  name: string,
  allowed: readonly T[]
): T[] | undefined {
  const values = valuesAsked(asked, name)
  const unknown = values?.find(
    value => !(allowed as readonly string[]).includes(value)
  )
  if (unknown != null) throw badRequest(`Unknown ${name}: ${unknown}`)
  return values as T[] | undefined
}

/** The `season` filter of a league's assessments and drafts: one id, or none. */
export function seasonAsked(asked: unknown): string | undefined {
  if (asked === undefined) return undefined
  if (typeof asked !== 'string' || asked === '')
    throw badRequest('season must be one season id')
  return asked
}

/** The `externalId` filter of `GET /events`, `GET /users` and `GET /teams`. */
export function externalIdsAsked(asked: unknown): string[] | undefined {
  return valuesAsked(asked, 'externalId')
}
