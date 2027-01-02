import { Router } from 'express'
import { type Kysely, sql } from 'kysely'

import { asCreateTeamBody } from '../../common/createTeam'
import {
  badRequest,
  membersOnly,
  notFound,
  replayOutdated,
  unauthorized,
  updateRequired
} from '../../common/errors'
import type { PlayerRsvpCounts } from '../../common/eventInfo'
import { PROTOCOL_HEADER, replaysCurrent } from '../../common/gameSocket'
import { allowsForfeit } from '../../common/officialResult'
import { scoreboardOpen } from '../../common/scoreboard'
import {
  readsKeptBases,
  SCORING_FEATURE_HEADER,
  supportsScoringRecords
} from '../../common/scoring/teamRecord'
import { inningsPitched } from '../../common/statExtras'
import { asUserId } from '../../common/userId'
import {
  adminScopes,
  canCoach,
  canKeepSongs,
  canManageRoster,
  canManageTeam,
  canScore,
  canSeeGame,
  canSeeTeam,
  crossDivisionScope,
  gameScope,
  givenRolesOnTeams,
  guardedPlayers,
  nonMemberTeam,
  openablePeople,
  roleScopes,
  type VisibleScopes,
  visibleScopes
} from '../access'
import { onePerson } from '../admin/people'
import { priorTeamChoices } from '../assessments/candidates'
import { isMachine } from '../auth/sessions'
import type { ValkeyCache } from '../cache/valkeyCache'
import type { Database } from '../db/database'
import { isRealVideo } from '../db/realVideos'
import { teamNames, teamStandings } from '../db/teamLookups'
import { draftTeamSearch } from '../drafts/board'
import { creditsForHighlight } from '../events/credits'
import { teamEventDetail } from '../events/eventInfo'
import {
  eventWindow,
  parseTeamGamesQuery,
  schedulePageAsk
} from '../events/eventListQuery'
import { teamPlayerRsvps } from '../events/playerRsvps'
import { holdsKeptBases } from '../events/postPlays'
import {
  accessibleVideoGames,
  hasVideoFilter,
  videoCollectionFilter
} from '../events/videoCollections'
import { videoSearchDetails } from '../events/videoSearchDetails'
import { whyEmpty } from '../events/whyEmpty'
import { needsRulesUpdate, RULES_UPDATE_MESSAGE } from '../gameRules/gate'
import { gameRulesBothWays } from '../gameRules/loadGameRules'
import { resolvedFenceDistance } from '../games/fenceDistance'
import { gameIsLive } from '../games/gameLive'
import { officialResultOf } from '../games/officialResult'
import { gameAvailability } from '../games/rosterAvailability'
import { hasRecapPlaysSql, showsScoringSql } from '../games/scoringActivity'
import { isWithdrawnKey, publicUserId } from '../games/withdrawn'
import { publicNames } from '../groups/playerNamePrivacy'
import {
  HIGHLIGHT_EVENT_COLUMNS,
  highlightEvent,
  withDropped
} from '../highlights'
import { cleanBody } from '../jsonBody'
import { receivingVideoIds } from '../live/receiving'
import { imageUrl } from '../media/imageUrls'
import type { MediaContext } from '../media/mediaContext'
import { posterSecond, posterUrl, warmPosters } from '../media/posters'
import { stillUrl } from '../media/stills'
import { warmVideoStills } from '../media/videoStills'
import { setAudit } from '../middleware/withAudit'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { hasRecordedPlays } from '../replay/replayable'
import { annotatePending, pendingSchedule } from '../schedule/pendingProjection'
import {
  type ScoreboardStore,
  ScoreboardUnavailable
} from '../scoreboard/scoreboardStore'
import {
  gameStatistics,
  playbackBoard,
  playbackLine,
  statisticsQuery
} from '../scoring/gameStatistics'
import {
  crossFor,
  gameTeamDivisions,
  type GameTeamsRow
} from '../seasons/crossDivision'
import { highlightSettings } from '../settings'
import {
  advancedTotals,
  battingLines,
  battingRates,
  lastBatterPitches,
  mbaCounts,
  opponentSplitsByUser,
  pitchingLines,
  pitchingRates,
  withAdvancedBatting,
  withAdvancedPitching,
  withGameRules
} from '../stats'
import { boxScoreOrder, gamePlays, pitchingOrder } from '../stats/boxScoreOrder'
import { teamRecords } from '../stats/records'
import {
  boxScoreStatReads,
  gameStatRules,
  statRows,
  type StatRowWithGame
} from '../stats/rows'
import { gameStatsStatus } from '../statsBuilder/status'
import { createTeam } from '../teams/createTeam'
import { followMerges } from '../teams/followMerges'
import { teamRoster } from '../teams/teamRoster'
import { gameUmpires } from '../umpires/assignments'
import { gameNames } from '../users/nameBook'
import { readerOf } from '../users/readerNames'
import {
  externalIdsAsked,
  schedulableDivisionIds,
  type ScheduleFilter,
  scheduleOf,
  schedulePage,
  valuesAsked
} from './divisions'
import { forfeitAllowed } from './forfeit'
import { publicGamesRoute } from './publicGames'

/** The kinds of team `GET /teams?kind=` lists. */
type TeamKindAsked = 'full' | 'external' | 'any'

/** `kind`: `full` unless asked, and one of the three. */
function kindAsked(asked: unknown): TeamKindAsked {
  if (asked === undefined) return 'full'
  if (asked === 'full' || asked === 'external' || asked === 'any') return asked
  throw badRequest('kind must be full, external or any')
}

/**
 * The watch path: teams, then that team's games newest first, then one game
 * with its videos and the highlights underneath them.
 *
 * Anybody signed in who is a member of neither side reads the **non-member
 * view** (`nonMemberTeam`, or for a game `canSeeGame` false), following the
 * team or not: the team's roster without pictures, its schedule, and each
 * game's score, innings and highlights. The figures, the box score and the
 * video itself answer 403 `membersOnly`, since the team and the game are no
 * secret from them. A team, game or video that is not there answers 404.
 * Signed out, the public page is all there is.
 *
 * `store` is the scoreboard's, which a game's answer asks whether its board
 * is open. Without one, or with Redis away, the game says `scoreboard: null`
 * and is otherwise the same.
 */
export function teamRoutes(
  db: Kysely<Database>,
  media: MediaContext,
  store?: ScoreboardStore,
  /** Where team rosters' cores are kept, outside write transactions. */
  rosterCache?: ValkeyCache
): Router {
  const router = Router()

  router.get(
    '/teams',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      if (req.query.poolLeague !== undefined) {
        res.json(await priorTeamChoices(db, actor, req.query))
        return
      }
      if (req.query.draftLeague !== undefined) {
        res.json(await draftTeamSearch(db, actor, media.space, req.query))
        return
      }
      if (hasVideoFilter(req.query)) {
        const filter = videoCollectionFilter(req.query)
        const games = await accessibleVideoGames(db, actor, filter)
        const details = await videoSearchDetails(
          db,
          games.map(game => game.gameId)
        )
        const ids = [
          ...new Set(games.flatMap(game => [game.homeTeamId, game.awayTeamId]))
        ]
        const teams =
          ids.length === 0
            ? []
            : await db
                .selectFrom('teams')
                .select([
                  'id',
                  'name',
                  'short_name as shortName',
                  'logo_path as logoPath',
                  'kind'
                ])
                .where('id', 'in', ids)
                .where('merged_into', 'is', null)
                .execute()
        const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
        const admins = await adminScopes(db, actor.userId, actor.isAdmin)
        const person = await onePerson(db, actor.userId)
        const follows = await db
          .selectFrom('team_follows')
          .select('team_id')
          .where('user_id', 'in', person.userIds)
          .execute()
        const followed = new Set(follows.map(row => row.team_id))
        const latest = new Map<string, number>()
        for (const game of games) {
          for (const id of [game.homeTeamId, game.awayTeamId])
            latest.set(
              id,
              Math.max(latest.get(id) ?? 0, game.uploadedAt.getTime())
            )
        }
        res.json(
          teams
            .filter(team =>
              team.name.toLowerCase().includes(filter.q.toLowerCase())
            )
            .sort(
              (a, b) =>
                [a.name.localeCompare(b.name), a.id.localeCompare(b.id)].find(
                  order => order !== 0
                ) ?? 0
            )
            .slice(filter.offset, filter.offset + filter.limit)
            .map(team => ({
              ...team,
              videoDivision: details.teams.get(team.id) ?? null,
              latestVideoAt: new Date(latest.get(team.id)!).toISOString(),
              videoRelationship:
                scopes.memberTeamIds?.has(team.id) === true
                  ? 'member'
                  : followed.has(team.id)
                    ? 'following'
                    : canManageTeam(admins, team.id)
                      ? 'admin'
                      : 'other',
              logoUrl: imageUrl(media.space, team.logoPath),
              record: null
            }))
        )
        return
      }
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)

      const externalIds = externalIdsAsked(req.query.externalId)
      const divisionsAsked = valuesAsked(req.query.division, 'division')
      const kind = kindAsked(req.query.kind)
      if (kind !== 'full' && divisionsAsked == null) {
        throw badRequest('kind needs division')
      }

      // Asked by division: the division's own teams, and with `kind` the
      // external teams its games were played against, whoever the caller
      // belongs to, as `GET /divisions/:divisionId/teams` lists them. A division the
      // caller can neither see nor schedule in is not there.
      if (divisionsAsked != null) {
        await mustSeeDivisions(
          db,
          divisionsAsked,
          actor.userId,
          actor.isAdmin,
          scopes
        )
      }
      const inDivisions =
        divisionsAsked == null
          ? undefined
          : await divisionTeamIds(db, divisionsAsked, kind)

      // Otherwise external teams are opponents, not teams anybody belongs
      // to: they appear on a game and nowhere else, admin or not.
      let query = db
        .selectFrom('teams')
        .leftJoin('games', join =>
          join.on(eb =>
            eb.or([
              eb('games.home_team_id', '=', eb.ref('teams.id')),
              eb('games.away_team_id', '=', eb.ref('teams.id'))
            ])
          )
        )
        .select([
          'teams.id as id',
          'teams.name as name',
          'teams.short_name as short_name',
          'teams.logo_path as logo_path',
          'teams.kind as kind'
        ])
        .select(eb => eb.fn.max('games.start_at').as('lastPlayedAt'))
        // Which ids other systems know the team by, so a caller that asked
        // by one can tell which team answered to which.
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
            .where('external_ids.entity_type', '=', 'team')
            .whereRef('external_ids.entity_id', '=', 'teams.id')
            .as('externalIds')
        )
        // A team merged into another is that team now: it has no games of
        // its own, and an id it still holds must not find it.
        .where('teams.merged_into', 'is', null)
      if (inDivisions != null) {
        query = query.where('teams.id', 'in', inDivisions)
      } else {
        query = query.where('teams.kind', '=', 'full')
        if (!scopes.isAdmin) {
          query = query.where('teams.id', 'in', [...scopes.teamIds])
        }
      }
      if (externalIds != null) {
        query = query.where(eb =>
          eb.exists(
            eb
              .selectFrom('external_ids')
              .select('external_ids.id')
              .where('external_ids.entity_type', '=', 'team')
              .whereRef('external_ids.entity_id', '=', 'teams.id')
              .where('external_ids.external_id', 'in', externalIds)
          )
        )
      }
      const nothing =
        inDivisions != null
          ? inDivisions.length === 0
          : !scopes.isAdmin && scopes.teamIds.size === 0
      const teams = nothing
        ? []
        : await query
            .groupBy([
              'teams.id',
              'teams.name',
              'teams.short_name',
              'teams.logo_path',
              'teams.kind'
            ])
            // A team has no division of its own to sort by — only a division
            // does — so the honest ordering is when it last played. The team
            // somebody is here to look at is almost always the one that
            // played last night. A team that has never played has no date,
            // and sorts to the bottom rather than to the top, which is where
            // SQL puts a null by default on a descending sort.
            .orderBy('lastPlayedAt', ob => ob.desc().nullsLast())
            .orderBy('teams.name')
            .execute()

      // A record is per division, read from the finished games' scores, so it
      // moves the moment a game does. The most recent division is the one a team
      // page shows.
      // Asked by division, a team's record is only from the divisions asked: the
      // caller may see those, and maybe none of the team's others.
      const counted = (
        await teamRecords(db, { teamIds: teams.map(team => team.id) })
      ).filter(
        record =>
          divisionsAsked == null ||
          (record.divisionId != null &&
            divisionsAsked.includes(record.divisionId))
      )
      const divisionIds = [
        ...new Set(
          counted
            .map(record => record.divisionId)
            .filter((id): id is string => id != null)
        )
      ]
      const divisions =
        divisionIds.length === 0
          ? []
          : await db
              .selectFrom('divisions')
              .select(['id', 'name', 'year'])
              .where('id', 'in', divisionIds)
              .execute()
      const records = counted.map(record => {
        const division = divisions.find(row => row.id === record.divisionId)
        return {
          ...record,
          divisionName: division?.name ?? null,
          divisionYear: division?.year ?? null
        }
      })
      const newest = new Map<string, (typeof records)[number]>()
      for (const row of records) {
        const held = newest.get(row.teamId)
        if (
          held == null ||
          (row.divisionYear ?? 0) > (held.divisionYear ?? 0)
        ) {
          newest.set(row.teamId, row)
        }
      }

      res.json(
        teams.map(team => {
          const record = newest.get(team.id)
          return {
            id: team.id,
            name: team.name,
            shortName: team.short_name,
            logoPath: team.logo_path,
            logoUrl: imageUrl(media.space, team.logo_path),
            record:
              record == null || record.w + record.l + record.t === 0
                ? null
                : {
                    w: record.w,
                    l: record.l,
                    t: record.t,
                    divisionName: record.divisionName
                  },
            externalIds: team.externalIds ?? [],
            kind: team.kind
          }
        })
      )
    })
  )

  /** Refuses, as not there, a division the caller can neither see nor schedule. */
  async function mustSeeDivisions(
    db: Kysely<Database>,
    divisionIds: string[],
    userId: string,
    isAdmin: boolean,
    scopes: { divisionIds: Set<string> }
  ): Promise<void> {
    const found = await db
      .selectFrom('divisions')
      .select('id')
      .where('id', 'in', divisionIds)
      .execute()
    if (found.length !== new Set(divisionIds).size) throw notFound()
    if (isAdmin) return
    const unseen = divisionIds.filter(id => !scopes.divisionIds.has(id))
    if (unseen.length === 0) return
    const schedulable = await schedulableDivisionIds(db, userId, isAdmin)
    if (unseen.some(id => !schedulable.has(id))) throw notFound()
  }

  /**
   * The teams of these divisions, of the kind asked: their own full teams, the
   * external teams on either side of their games, or both. A merged team is
   * the team it was merged into, and each is listed once.
   */
  async function divisionTeamIds(
    db: Kysely<Database>,
    divisionIds: string[],
    kind: TeamKindAsked
  ): Promise<string[]> {
    // A division's own teams, and the external teams its games were played
    // against: a full team that played one of its games from outside it is
    // neither.
    const members = new Set<string>()
    const opponents = new Set<string>()
    if (kind !== 'external') {
      const rows = await db
        .selectFrom('division_teams')
        .select('team_id')
        .where('division_id', 'in', divisionIds)
        .where('active', '=', true)
        .execute()
      for (const row of rows) members.add(row.team_id)
    }
    if (kind !== 'full') {
      const games = await db
        .selectFrom('games')
        .select(['home_team_id', 'away_team_id'])
        .where('division_id', 'in', divisionIds)
        .execute()
      for (const game of games) {
        opponents.add(game.home_team_id)
        opponents.add(game.away_team_id)
      }
    }
    const found = [...new Set([...members, ...opponents])]
    if (found.length === 0) return []
    // Read once; only a merged team needs its merges followed.
    const rows = await db
      .selectFrom('teams')
      .select(['id', 'kind', 'merged_into'])
      .where('id', 'in', found)
      .execute()
    const followed = new Set<string>()
    for (const row of rows) {
      if (!members.has(row.id) && row.kind !== 'external') continue
      followed.add(
        row.merged_into == null ? row.id : await followMerges(db, row.id)
      )
    }
    if (followed.size === 0) return []
    const wanted: Array<'full' | 'external'> =
      kind === 'any' ? ['full', 'external'] : [kind]
    const kept = await db
      .selectFrom('teams')
      .select('id')
      .where('id', 'in', [...followed])
      .where('kind', 'in', wanted)
      .execute()
    return kept.map(row => row.id)
  }

  /**
   * Makes a team, standalone or in a division, known by the ids another
   * system has for it. Anybody signed in may; the caller becomes the team's
   * administrator. Putting it in an existing division takes an administrator
   * of that division or its league. A body whose external id already names a
   * team the caller can see makes nothing and answers that team with 200.
   */
  router.post(
    '/teams',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const body = cleanBody(asCreateTeamBody, req.body)
      const answer = await createTeam(db, body, actor)

      setAudit(res.locals, {
        entityType: 'team',
        entityId: answer.id,
        after: answer.created
          ? {
              name: answer.name,
              divisionId: answer.division?.id ?? null,
              divisionCreated: answer.division?.created ?? false,
              externalIds: body.externalIds
            }
          : undefined
      })
      res.status(answer.created ? 201 : 200).json(answer)
    })
  )

  router.get(
    '/teams/:teamId/games',
    publicGamesRoute(db, 'team'),
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const teamId = pathParam(req.params.teamId)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      const outside = await nonMemberTeam(db, actor, scopes, teamId)
      if (!outside && !canSeeTeam(scopes, teamId)) throw notFound()

      const parsed = parseTeamGamesQuery(req.query)
      const now = new Date()
      const filter: ScheduleFilter = {
        ...eventWindow(parsed, now),
        now,
        hasVideo: parsed.hasVideo,
        limit: parsed.limit,
        teamId,
        actor,
        gamesOnly: outside,
        // A non-member sees this team's games as if it were their only team,
        // and nothing their own scopes would add.
        visible: outside
          ? {
              teamIds: new Set([teamId]),
              divisionIds: new Set(),
              isAdmin: false
            }
          : scopes
      }
      const page = parsed.paged
        ? await schedulePage(db, media, filter, schedulePageAsk(parsed, now))
        : undefined
      const rows = page?.items ?? (await scheduleOf(db, media, filter))
      const attendance = outside
        ? new Map<string, PlayerRsvpCounts>()
        : await teamPlayerRsvps(
            db,
            teamId,
            rows.filter(row => !row.pendingApproval)
          )
      const items = rows.map(({ homeLogoPath, awayLogoPath, ...row }) => ({
        ...row,
        ...(attendance.has(row.id)
          ? { playerRsvps: attendance.get(row.id) }
          : {}),
        homeLogoUrl: imageUrl(media.space, homeLogoPath),
        awayLogoUrl: imageUrl(media.space, awayLogoPath)
      }))
      res.json(page == null ? items : { ...page, items })
    })
  )

  router.get(
    '/games/:gameId',
    withAsync(async (req, res) => {
      const actor = req.actor
      const gameId = pathParam(req.params.gameId)
      const event =
        actor == null ? null : await teamEventDetail(db, actor, gameId)
      if (event != null) {
        res.json(event)
        return
      }
      const scopes =
        actor == null
          ? null
          : await visibleScopes(db, actor.userId, actor.isAdmin)

      const game = await db
        .selectFrom('games')
        .selectAll()
        .select(resolvedFenceDistance.as('resolved_fence_distance_ft'))
        .select(showsScoringSql.as('hasScoringEvents'))
        .select(hasRecapPlaysSql.as('hasRecapPlays'))
        .where('id', '=', gameId)
        .executeTakeFirst()
      if (game == null) throw notFound()
      const scope = gameScope(game)
      // Games are public: members of either side or its division get the
      // full detail, and everybody else gets the non-member view.
      const nonMemberView = scopes == null || !canSeeGame(scopes, scope)

      const videos = await db
        .selectFrom('videos')
        .select([
          'id',
          'kind',
          'title',
          'status',
          'storage',
          'space_secret',
          'start_at',
          'duration_sec',
          'width',
          'height',
          'codecs',
          'num_cameras',
          'sync_offset_sec'
        ])
        .where('game_id', '=', gameId)
        .where('hidden', '=', false)
        .where(isRealVideo)
        // As they arrived. `kind` sorted them alphabetically, which put
        // `combined` first — so the mosaic led the picker, and "the first
        // four" would tick the very thing the multi-camera view replaces into
        // the top-left quadrant. `created_at` on its own is import time rather
        // than upload order, and a camera backfilled a week late would sort a
        // week after its siblings, so the recording's own start wins where it
        // has one.
        .orderBy(sql`coalesce(start_at, created_at)`)
        .orderBy('id')
        .execute()
      const receiving = await receivingVideoIds(
        db,
        videos.filter(video => video.status === 'live').map(video => video.id)
      )

      // Whether this caller runs the game, and so may override its scoreboard:
      // a manager of either side or anybody above one. It needs no Redis.
      const editors =
        actor == null
          ? null
          : await adminScopes(db, actor.userId, actor.isAdmin)
      const mayOverride =
        editors != null &&
        (canManageTeam(editors, game.home_team_id) ||
          canManageTeam(editors, game.away_team_id))

      const names = await teamNames(db, [game.home_team_id, game.away_team_id])
      // Whether to offer Score Game: a scorekeeper of either team, which
      // every administrator of it is. The events route holds the same rule.
      // And whether to offer DJ Game: a songkeeper of either team, which
      // every scorekeeper is. And the sides whose lineups this caller saves
      // as their team's coach or assistant, as the lineups route allows.
      const roles =
        actor == null ? null : await roleScopes(db, actor.userId, actor.isAdmin)

      // Each side's record in the division this game was played in, or for
      // a crossover that counts in both, in its own of the two.
      const recordRows = await teamRecords(db, {
        teamIds: [game.home_team_id, game.away_team_id],
        ...(game.cross_division_id == null && { divisionId: game.division_id })
      })
      const logos = await db
        .selectFrom('teams')
        .select(['id', 'logo_path'])
        .where('id', 'in', [game.home_team_id, game.away_team_id])
        .execute()
      const logoOf = (teamId: string): string | null =>
        imageUrl(
          media.space,
          logos.find(row => row.id === teamId)?.logo_path ?? null
        )

      const recordOf = (teamId: string): string | null => {
        const divisionId = crossFor(game, teamId) ?? game.division_id
        const row = recordRows.find(
          item => item.teamId === teamId && item.divisionId === divisionId
        )
        if (row == null || row.w + row.l + row.t === 0) return null
        return row.t > 0 ? `${row.w}–${row.l}–${row.t}` : `${row.w}–${row.l}`
      }

      // The frames the card and the picker are about to ask for.
      warmPosters(
        media,
        videos
          .filter(video => video.status === 'ready')
          .map(video => ({
            gameId,
            videoId: video.id,
            storage: video.storage,
            spaceSecret: video.space_secret,
            durationSec: video.duration_sec
          }))
      ).catch(() => undefined)

      const [pending] = annotatePending(
        [game],
        await pendingSchedule(db, actor, new Date(), {
          publishedGameIds: [game.id],
          includeNew: false
        })
      )
      const assigned =
        actor == null || nonMemberView
          ? undefined
          : await givenRolesOnTeams(db, [game.away_team_id, game.home_team_id])
      const availability = await gameAvailability(db, game, {
        roster: false,
        // The guests are shown only to a member.
        reader: nonMemberView ? undefined : readerOf(actor)
      })
      const mayScore =
        !nonMemberView &&
        roles != null &&
        (canScore(roles, game.home_team_id) ||
          canScore(roles, game.away_team_id))
      const answer = {
        id: game.id,
        umpires: await gameUmpires(
          db,
          game.id,
          media,
          readerOf(actor),
          // Acceptance into the league decides, not membership of a team.
          actor ?? undefined
        ),
        guests: availability.guests,
        unrostered: availability.unrostered,
        guestPlayers:
          actor == null || nonMemberView
            ? { away: [], home: [] }
            : availability.guestPlayers,
        pendingApproval: pending.pendingApproval,
        pendingRequestId: pending.pendingRequestId,
        homeTeamId: game.home_team_id,
        awayTeamId: game.away_team_id,
        // Which set of plays the game holds: one more after each reset.
        generation: game.play_generation,
        homeTeamName: names.get(game.home_team_id) ?? '',
        awayTeamName: names.get(game.away_team_id) ?? '',
        divisionId: game.division_id,
        startAt: toIso(game.start_at),
        venue: game.venue,
        endAt: toIso(game.end_at),
        address: game.address,
        notes: nonMemberView ? null : game.notes,
        arrivalTimeDelta: nonMemberView ? null : game.arrival_time_delta,
        eventType: 'game',
        latitude: game.latitude,
        longitude: game.longitude,
        hasScoringEvents: game.hasScoringEvents,
        isGameLive: gameIsLive({
          startAt: toIso(game.start_at),
          endAt: toIso(game.end_at),
          status: game.status,
          hasScoringEvents: game.hasScoringEvents
        }),
        exhibition: game.exhibition,
        timezone: game.timezone,
        cancellationReason: game.cancellation_reason,
        withdrawnByTeamId: game.withdrawn_by_team_id,
        withdrawnByTeamName:
          game.withdrawn_by_team_id == null
            ? null
            : ((await teamNames(db, [game.withdrawn_by_team_id])).get(
                game.withdrawn_by_team_id
              ) ?? null),
        status: game.status,
        hasRecap: game.status === 'final' && game.hasRecapPlays,
        // The played scores: a final game's official result, which the
        // lists serve as its scores, is beside them.
        homeScore: game.home_score,
        awayScore: game.away_score,
        officialResult: officialResultOf(game),
        ingestStatus: game.ingest_status,
        ingestMessage: nonMemberView ? null : game.ingest_message,
        scoringOwner: nonMemberView ? null : game.scoringOwner,
        awayRecord: recordOf(game.away_team_id),
        homeRecord: recordOf(game.home_team_id),
        awayLogoUrl: logoOf(game.away_team_id),
        homeLogoUrl: logoOf(game.home_team_id),
        // A non-member reads the runs, by inning and in all, and none of the
        // totals the box score is made of.
        linescore: nonMemberView
          ? withoutTotals(game.linescore)
          : game.linescore,
        fenceDistanceFt: Number(game.resolved_fence_distance_ft),
        // The rules the game folds with: its locked ones once it has stored
        // anything scored, else what it resolves to today. A scorer also
        // reads those of the two teams the other way round.
        ...(await gameRulesBothWays(db, game, mayScore)),
        assignedRoles: {
          away: assigned?.get(game.away_team_id)?.get(actor!.userId) ?? [],
          home: assigned?.get(game.home_team_id)?.get(actor!.userId) ?? []
        },
        canScore: mayScore,
        canDj:
          !nonMemberView &&
          roles != null &&
          (canKeepSongs(roles, game.home_team_id) ||
            canKeepSongs(roles, game.away_team_id)),
        // The game page's gear, for somebody who may forfeit the game or undo
        // its forfeit and may change nothing else in it: an admin of the
        // visitors' division may not be a member here.
        canForfeit:
          actor != null &&
          editors != null &&
          allowsForfeit(await forfeitAllowed(db, actor, game, editors)),
        coachSides:
          nonMemberView || roles == null
            ? []
            : (['away', 'home'] as const).filter(side =>
                canCoach(
                  roles,
                  side === 'home' ? game.home_team_id : game.away_team_id
                )
              ),
        // Whether this is the non-member view, so the app draws it as one.
        nonMemberView,
        // Whether anything TeamStation scored is stored, so it can be
        // replayed: a recorded play, or a recorded at-bat in progress.
        replayable: await hasRecordedPlays(db, gameId, game.currentPlay),
        scoreboard: null as Awaited<ReturnType<typeof scoreboardOf>>,
        videos: videos.map(video => ({
          id: video.id,
          numCameras: video.num_cameras,
          syncOffsetSec: video.sync_offset_sec,
          posterUrl:
            video.status === 'ready'
              ? posterUrl(media, video.id, posterSecond(video.duration_sec))
              : null,
          kind: video.kind,
          title: video.title,
          status: video.status,
          receiving: receiving.has(video.id),
          storage: video.storage,
          startAt: toIso(video.start_at),
          durationSec: video.duration_sec,
          width: video.width,
          height: video.height,
          codecs: video.codecs
        }))
      }
      if (!nonMemberView)
        answer.scoreboard = await scoreboardOf(store, mayOverride, {
          startAt: new Date(game.start_at).getTime(),
          status: game.status,
          gameId
        })
      res.json(answer)
    })
  )

  router.get(
    '/videos/:videoId/highlights',
    withAsync(async (req, res) => {
      const videoId = pathParam(req.params.videoId)
      const personalized = req.query.personalized !== undefined
      let participant: string | undefined
      if (req.query.participant !== undefined) {
        if (!personalized)
          throw badRequest('participant requires personalized=1')
        try {
          participant = asUserId(req.query.participant)
        } catch {
          throw badRequest('participant must be a user id')
        }
      }
      if (personalized && req.query.personalized !== '1')
        throw badRequest('personalized must be 1')

      const video = await db
        .selectFrom('videos')
        .innerJoin('games', 'games.id', 'videos.game_id')
        .select([
          'videos.id as id',
          'videos.game_id as gameId',
          'videos.storage as storage',
          'videos.space_secret as spaceSecret',
          'videos.start_at as startAt',
          'videos.sync_offset_sec as syncOffsetSec',
          'videos.duration_sec as durationSec',
          'videos.hidden as hidden',
          'games.ingest_status as ingestStatus',
          'games.home_team_id as homeTeamId',
          'games.away_team_id as awayTeamId',
          'games.division_id as divisionId',
          crossDivisionScope.as('crossDivisionId')
        ])
        .where('videos.id', '=', videoId)
        .executeTakeFirst()
      // Anybody reads a game's highlights and their stills, a
      // member as part of the game and anybody else in the non-member view;
      // the video they seek into is for members. A video that is not there,
      // or hidden, is 404, as it is for playback.
      if (video == null || video.hidden) throw notFound()
      const preferredIds = new Set<number>()
      if (personalized) {
        const actor = req.actor
        if (actor == null) throw unauthorized()
        if (
          !canSeeGame(
            await visibleScopes(db, actor.userId, actor.isAdmin),
            video
          )
        )
          throw notFound()
        const users =
          participant === undefined
            ? [actor.userId, ...(await guardedPlayers(db, actor.userId))]
            : [participant]
        const aliases = (
          await Promise.all(
            users.map(async id => (await onePerson(db, id)).userIds)
          )
        ).flat()
        const ids = await db
          .selectFrom('gumbo_ids')
          .select('gumbo_id')
          .where('user_id', 'in', aliases)
          .execute()
        for (const row of ids) preferredIds.add(row.gumbo_id)
      }

      // A game whose plays did not add up is not offered as highlights until a
      // manager has accepted it: a wrong seek is worse than none.
      if (video.ingestStatus === 'scoreMismatch') {
        res.json({ withheld: 'scoreMismatch', highlights: [] })
        return
      }

      const events = await db
        .selectFrom('events')
        .select(HIGHLIGHT_EVENT_COLUMNS)
        .where('gameId', '=', video.gameId)
        .orderBy('atBatIndex')
        .execute()

      const credits = await creditsForHighlight(
        db,
        events.map(row => row.id)
      )
      // Each credit names its people by id, read from the game's book.
      const gameId = video.gameId ?? ''
      const book = (
        await gameNames(db, [gameId], { reader: readerOf(req.actor) })
      ).get(gameId)
      const nameOf = book?.nameOf ?? ((): undefined => undefined)
      const teams = await teamStandings(db)

      const settings = await highlightSettings(db)
      const computed = withDropped(
        // `undefined` keeps a play nobody has looked at; `[]` drops one that
        // was looked at and credited to nobody.
        events.map(row => highlightEvent(row, credits.get(row.id), nameOf)),
        {
          startAt: video.startAt == null ? null : new Date(video.startAt),
          syncOffsetSec: video.syncOffsetSec,
          durationSec: video.durationSec
        },
        settings,
        teams
      )
      const highlights = computed.highlights

      // A still is one frame of the video at the moment of the play, kept in
      // the Space beside the video and handed out as a signed URL to the API,
      // which redirects to it.
      const now = Date.now()
      const withStills = highlights.map(highlight => ({
        ...highlight,
        ...(personalized
          ? {
              preferred: (credits.get(highlight.eventId) ?? []).some(
                credit =>
                  (credit.creditUserId != null &&
                    preferredIds.has(credit.creditUserId)) ||
                  credit.assists.some(
                    assist =>
                      assist.creditUserId != null &&
                      preferredIds.has(assist.creditUserId)
                  )
              )
            }
          : {}),
        stillUrl: stillUrl(media, videoId, highlight.playOffsetSec, now)
      }))

      res.json({
        withheld: whyEmpty(highlights, events, video),
        // How many plays were left out because nobody could be named on them.
        // An empty list can then say which kind of empty it is.
        droppedCount: computed.dropped,
        highlights:
          participant === undefined
            ? withStills
            : withStills.filter(clip => clip.preferred === true)
      })

      // Answered first, then the frames are cut. The plan has ingest pre-warm
      // these; until a game can be ingested with its video already in place,
      // opening the list is what warms it, and a still that is not ready yet
      // is a missing thumbnail rather than a slow response.
      warmVideoStills(
        media,
        video.storage,
        videoId,
        video.spaceSecret,
        highlights
      ).catch(() => undefined)
    })
  )

  /**
   * Who is on a team.
   *
   * Players first and then everybody else, because the roster screen is read
   * by parents looking for one child. A person with no jersey still belongs on
   * the list — a late addition has a name before it has a number.
   */
  router.get(
    '/teams/:teamId/roster',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const teamId = pathParam(req.params.teamId)
      const fullNames = req.query.includeFullNames
      if (
        fullNames !== undefined &&
        fullNames !== 'true' &&
        fullNames !== 'false'
      )
        throw badRequest('includeFullNames must be true or false')
      if (fullNames === 'true') {
        const roles = await roleScopes(db, actor.userId, actor.isAdmin)
        if (!canManageRoster(roles, teamId)) throw notFound()
      }
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      if (canSeeTeam(scopes, teamId)) {
        res.json(
          await teamRoster(
            db,
            media.space,
            teamId,
            fullNames === 'true',
            actor,
            rosterCache,
            readerOf(actor),
            scopes
          )
        )
        return
      }
      if (!(await nonMemberTeam(db, actor, scopes, teamId))) throw notFound()
      // Staff imagery is public; other people's faces and family links are
      // not, nor the affiliation line, which on a team's own list names only
      // family. No scopes, so no line is read; the blanking below guards it.
      const roster = await teamRoster(
        db,
        media.space,
        teamId,
        false,
        actor,
        rosterCache,
        readerOf(actor),
        undefined
      )
      res.json(
        roster.map(entry => ({
          ...entry,
          avatarUrl:
            entry.section === 'admin' || entry.section === 'staff'
              ? entry.avatarUrl
              : null,
          guardianOf: undefined,
          affiliations: ''
        }))
      )
    })
  )

  /**
   * A team's batting and pitching across a division.
   *
   * Added up from the stored stat lines, which is where every figure on the
   * site comes from: one row per player per game, counted by walking the game
   * stream the way a scorebook does. A figure here and the same figure in a box
   * score are sums of the same rows, so they cannot disagree.
   */
  router.get(
    '/teams/:teamId/stats',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const teamId = pathParam(req.params.teamId)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      if (!canSeeTeam(scopes, teamId)) {
        if (await nonMemberTeam(db, actor, scopes, teamId)) throw membersOnly()
        throw notFound()
      }

      const divisionId =
        typeof req.query.divisionId === 'string'
          ? req.query.divisionId
          : undefined

      // One answer draws one side, so it reads that side's advanced counts.
      const side = req.query.kind === 'pitching' ? 'pitching' : 'batting'
      const advanced = req.query.advanced === 'true' ? side : undefined
      const read = await statRows(db, { teamId, divisionId, advanced })
      const rules = await gameStatRules(
        db,
        read.map(row => row.gameId)
      )
      const rows = withGameRules(read, rules.byGame)
      // An installed app reads the array; an app that knows the flags asks
      // for them, and the answer becomes `{lines, statFlags}`.
      const withFlags = req.query.withFlags === 'true'
      const totals = advanced == null ? undefined : advancedTotals(rows)
      const names = await publicNames(
        db,
        rows.map(row => ({
          person: {
            id: row.userId,
            firstName: row.firstName,
            lastName: row.lastName,
            displayName: row.displayName
          },
          teamId
        })),
        { reader: readerOf(actor) }
      )

      if (side === 'pitching') {
        const lines = pitchingLines(rows).map(line => ({
          ...line,
          userId: publicUserId(line.userId),
          shortName: names.get(line.userId) ?? 'Unknown',
          ip: inningsPitched(line.outs),
          rates: pitchingRates(line),
          ...withAdvancedPitching(line, totals)
        }))
        res.json(withFlags ? { lines, statFlags: rules.statFlags } : lines)
        return
      }
      const mba = mbaCounts(rows)
      const split = withFlags ? opponentSplitsByUser(rows) : new Map()
      const lines = battingLines(rows).map(line => ({
        ...line,
        userId: publicUserId(line.userId),
        shortName: names.get(line.userId) ?? 'Unknown',
        rates: battingRates(line, rules.statFlags, mba.get(line.userId)),
        ...(split.has(line.userId)
          ? { byOpponentDivision: split.get(line.userId) }
          : {}),
        ...withAdvancedBatting(line, totals)
      }))
      res.json(withFlags ? { lines, statFlags: rules.statFlags } : lines)
    })
  )

  router.get(
    '/games/:gameId/box-score',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      // Playback is the one view with replay source, which every older fold
      // misreads. Refused before the game is read; board and line stay open.
      if (
        req.query.view === 'playback' &&
        actor.apiKey == null &&
        !isMachine(actor) &&
        !replaysCurrent(req.header(PROTOCOL_HEADER))
      )
        throw replayOutdated('Update TeamStation to replay this game.')
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)

      const game = await db
        .selectFrom('games')
        .select([
          'home_team_id',
          'away_team_id',
          'division_id',
          'cross_division_id',
          'counts_in_both'
        ])
        .where('id', '=', gameId)
        .executeTakeFirst()
      if (game == null) throw notFound()
      const scope = gameScope(game)
      // Anybody signed in reads the game, so it is no secret: the lines are
      // for members.
      if (!canSeeGame(scopes, scope)) throw membersOnly()

      const historical = statisticsQuery(req.query)
      // The board and line are the public timelines, whoever reads them;
      // playback names its reader's players as the box score does.
      if (historical !== null) {
        // Only playback holds replay source, and an API key or a machine
        // reads it whatever its records need.
        const checksFeatures =
          req.query.view === 'playback' &&
          actor.apiKey == null &&
          !isMachine(actor)
        const features = req.get(SCORING_FEATURE_HEADER)
        // An older build asks again on every change to the game: it is
        // refused before the plays are read.
        if (
          checksFeatures &&
          !readsKeptBases(features) &&
          (await holdsKeptBases(db, gameId))
        )
          throw updateRequired('Update TeamStation to replay this game.')
        const answer =
          req.query.view === 'board'
            ? await playbackBoard(db, gameId, historical)
            : req.query.view === 'line'
              ? await playbackLine(db, gameId, historical)
              : await gameStatistics(db, gameId, historical, {
                  reader: readerOf(actor)
                })
        // Replay source whose records need scoring features the reader
        // lacks; the protocol gate already ran at the top.
        if (
          'source' in answer &&
          checksFeatures &&
          !supportsScoringRecords(features, [
            ...answer.source.plays,
            answer.source.currentPlay
          ])
        )
          throw updateRequired('Update TeamStation to replay this game.')
        // An app that folds every game as Baseball would replay this source
        // under the wrong rules.
        if (
          'source' in answer &&
          (await needsRulesUpdate(
            db,
            gameId,
            actor,
            Number(req.header(PROTOCOL_HEADER))
          ))
        )
          throw updateRequired(RULES_UPDATE_MESSAGE)
        res.json(answer)
        return
      }

      // Before the lines: a build that lands between the two then marks its
      // own lines pending, which costs a reader one more read. The other way
      // round it would mark the lines it replaced as built.
      const stats = await gameStatsStatus(db, gameId)
      const [gameRows, rules, teamLines] = await boxScoreStatReads(db, gameId)
      const rows = withGameRules(gameRows, rules.byGame)
      const names = await publicNames(
        db,
        rows.map(row => ({
          person: {
            id: row.userId,
            firstName: row.firstName,
            lastName: row.lastName,
            displayName: row.displayName
          },
          teamId: row.teamId
        })),
        { reader: readerOf(actor) }
      )

      // The average beside a name is read as what kind of hitter somebody is,
      // so it is their division to date rather than their afternoon: three
      // at-bats say nothing, and a box score has always printed the running
      // figure.
      // The division each line counts in (`statDivision`): its team's in
      // this game's season. The average beside it and the Player screen its
      // name opens both read that one.
      const lineDivision = await lineDivisions(db, game)
      const divisionAvg = await averagesToDate(
        db,
        gameId,
        game.division_id,
        scopes,
        rows,
        lineDivision
      )
      // Whose page a line may open: nobody's for a withdrawn line or a pool
      // player the viewer could not already see.
      const opens = await openablePeople(
        db,
        scopes,
        actor.userId,
        rows.map(row => row.userId).filter(id => !isWithdrawnKey(id))
      )

      // Who each line is in the game's plays, so a replay can open its names.
      const gumboIds = new Map<string, number[]>()
      for (const row of rows) {
        const ids = gumboIds.get(row.userId) ?? []
        if (!ids.includes(row.gumboId)) ids.push(row.gumboId)
        gumboIds.set(row.userId, ids)
      }

      // The pitchers' order always needs the game's plays, and the batters'
      // order needs them while a line has no first appearance: one read
      // serves both.
      const plays = await gamePlays(db, gameId)
      const lbfp = lastBatterPitches(rows)
      const pitching = (
        await pitchingOrder(db, gameId, pitchingLines(rows), plays)
      ).map(line => ({
        ...line,
        userId: publicUserId(line.userId),
        gumboIds: gumboIds.get(line.userId) ?? [],
        openable: opens.has(line.userId),
        shortName: names.get(line.userId) ?? 'Unknown',
        countedDivisionId: lineDivision(line.teamId),
        ip: inningsPitched(line.outs),
        lbfp: lbfp.get(line.userId) ?? null,
        rates: pitchingRates(line)
      }))
      const lines = await boxScoreOrder(db, gameId, battingLines(rows), plays)
      const mba = mbaCounts(rows)
      // The batter a withdrawn line stands in for in this game, so an order
      // that still names him shows the line, not his name beside it. The
      // game's plays name him already.
      const standsFor = new Map(
        rows.flatMap(row =>
          isWithdrawnKey(row.userId) ? [[row.userId, row.gumboId] as const] : []
        )
      )

      res.json({
        batting: lines.map(line => ({
          ...line,
          userId: publicUserId(line.userId),
          gumboIds: gumboIds.get(line.userId) ?? [],
          openable: opens.has(line.userId),
          shortName: names.get(line.userId) ?? 'Unknown',
          rates: battingRates(line, rules.statFlags, mba.get(line.userId)),
          divisionAvg: divisionAvg.get(line.userId) ?? null,
          countedDivisionId: lineDivision(line.teamId),
          standsFor: standsFor.get(line.userId) ?? null
        })),
        pitching,
        stats,
        statFlags: rules.statFlags,
        teamLines
      })
    })
  )

  return router
}

/**
 * Whether a game's scoreboard is open, and whether this caller may override
 * it: null when there is no store or Redis is away, which leaves the
 * Scoreboard option on the Score Game screen unavailable. Whoever may score
 * the game may override its board.
 */
async function scoreboardOf(
  store: ScoreboardStore | undefined,
  mayScore: boolean,
  game: { gameId: string; startAt: number; status: string }
): Promise<{ open: boolean; mayOverride: boolean } | null> {
  if (store == null) return null
  let keyExists: boolean
  try {
    keyExists = await store.exists(game.gameId)
  } catch (error) {
    if (error instanceof ScoreboardUnavailable) return null
    throw error
  }
  return {
    open: scoreboardOpen(game, keyExists, store.now()),
    mayOverride: mayScore
  }
}

/**
 * A stored line score as a non-member reads it: each side's runs by inning and
 * in all, with its hits, errors, walks, strikeouts, home runs and hit batters
 * left null, as a game whose plays cannot say them reads. Its innings keep
 * their numbers and runs alone, so the runs stay in their own innings.
 */
function withoutTotals(linescore: unknown): unknown {
  if (linescore == null) return null
  const { away, home, innings } = linescore as {
    away: object
    home: object
    innings?: unknown
  }
  return {
    away: { ...away, ...WITHHELD },
    home: { ...home, ...WITHHELD },
    ...(Array.isArray(innings) ? { innings: innings.map(runsOnly) } : {})
  }
}

const WITHHELD = { h: null, e: null, bb: null, k: null, hr: null, hbp: null }

/** An inning of a stored line score with its number and each side's runs. */
function runsOnly(inning: unknown): unknown {
  const { num, away, home } = inning as {
    num: unknown
    away?: { runs?: unknown }
    home?: { runs?: unknown }
  }
  const side = (one?: { runs?: unknown }): object =>
    typeof one?.runs === 'number' ? { runs: one.runs } : {}
  return { num, away: side(away), home: side(home) }
}

/**
 * Express 5 types a path parameter as `string | string[]`, because a route can
 * repeat one. None of ours do, so anything else is a malformed URL and gets
 * the same 404 as an id that does not exist.
 */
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

/**
 * The division a line of `game` counts in, by its team (`statDivision`): each
 * side's own division of the game's season, and the game's division for a
 * side with none there (an external opponent) or a line with no team. A game
 * with no division counts in none.
 */
async function lineDivisions(
  db: Kysely<Database>,
  game: GameTeamsRow
): Promise<(teamId: string | null) => string | null> {
  const filed = game.division_id
  if (filed == null) return () => null
  const sides = await gameTeamDivisions(db, game)
  return teamId =>
    teamId === game.home_team_id
      ? (sides.home ?? filed)
      : teamId === game.away_team_id
        ? (sides.away ?? filed)
        : filed
}

/**
 * Each batter's average for the division, up to and including this game.
 *
 * The average printed beside a name in a box score is read as what kind of
 * hitter somebody is, and one afternoon does not say. So it is counted over
 * each currently visible game up to this one whose line counts in the
 * division his line in this game counts in (`statDivision`): each team's
 * own, in a game between teams of two divisions. For a game with no
 * division, only visible games involving these teams contribute.
 */
async function averagesToDate(
  db: Kysely<Database>,
  gameId: string,
  divisionId: string | null,
  scopes: VisibleScopes,
  /** The game's own lines, as the box score read them. */
  lines: readonly StatRowWithGame[],
  /** The division a line of this game's team counts in (`lineDivisions`). */
  lineDivision: (teamId: string | null) => string | null
): Promise<Map<string, number>> {
  const game = await db
    .selectFrom('games')
    .select(['start_at', 'home_team_id', 'away_team_id'])
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) return new Map()
  // Up to and including this one, by when it was played. A game with no date
  // cannot be placed in the order, so it counts only for its own box score.
  const playedBy = game.start_at == null ? undefined : new Date(game.start_at)
  const averages = (rows: StatRowWithGame[]): Map<string, number> => {
    const out = new Map<string, number>()
    for (const line of battingLines(rows)) {
      if (line.ab > 0) out.set(line.userId, line.h / line.ab)
    }
    return out
  }

  // A one-off belongs to no division, and the only honest answer for it is
  // visible games these two teams have played.
  if (divisionId == null)
    return averages(
      await statRows(db, {
        visibleGames: scopes,
        teamIds: [game.home_team_id, game.away_team_id],
        playedBy,
        noCountedDivision: true
      })
    )

  const home = lineDivision(game.home_team_id) ?? divisionId
  const away = lineDivision(game.away_team_id) ?? divisionId
  const reads = new Map<string, Promise<Map<string, number>>>()
  const read = async (division: string): Promise<Map<string, number>> => {
    const held = reads.get(division)
    if (held != null) return await held
    const reading = statRows(db, {
      visibleGames: scopes,
      divisionId: division,
      playedBy
    }).then(averages)
    reads.set(division, reading)
    return await reading
  }
  if (home === divisionId && away === divisionId) return await read(divisionId)

  // Each batter's average is that of the one division his line in this game
  // counts in, so a batter who changed teams between two divisions is not
  // given the sum of both.
  const out = new Map<string, number>()
  await Promise.all([read(home), read(away)])
  for (const line of lines) {
    if (out.has(line.userId)) continue
    const average = (await read(lineDivision(line.teamId) ?? divisionId)).get(
      line.userId
    )
    if (average != null) out.set(line.userId, average)
  }
  return out
}
