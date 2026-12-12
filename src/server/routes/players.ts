import { Router } from 'express'
import { type Kysely, sql } from 'kysely'

import { birthMonthText } from '../../common/age'
import {
  badRequest,
  forbidden,
  notFound,
  unauthorized
} from '../../common/errors'
import type { PlayerAddTold } from '../../common/notifications'
import { outcomeName } from '../../common/outcomes'
import {
  asPersonSettings,
  asPlayerSettings,
  asRosterPlayerBody
} from '../../common/playerSettings'
import { asUserId } from '../../common/userId'
import {
  canManageRoster,
  canSeePerson,
  canSeePlayedFor,
  guardsPerson,
  heldByOpenAdd,
  mayEditName,
  mayManagePlayer,
  mayViewFullName,
  openAddTeams,
  roleScopes,
  teamsPlayedOnNow,
  visibleScopes
} from '../access'
import { lockPlayerEdits, onePerson } from '../admin/people'
import type { ValkeyCache } from '../cache/valkeyCache'
import { lockTeams } from '../db/advisoryLocks'
import type { Database } from '../db/database'
import { isRealVideo } from '../db/realVideos'
import {
  type Answer,
  answerOnce,
  idempotentCallOf
} from '../db/syncIdempotency'
import { teamNames, teamStandings } from '../db/teamLookups'
import { creditsForPlayer } from '../events/credits'
import { withdrawnGames } from '../games/withdrawn'
import { publicNames } from '../groups/playerNamePrivacy'
import { guardianInviteAs } from '../groups/requests'
import {
  HIGHLIGHT_EVENT_COLUMNS,
  highlightEvent,
  highlightSpans,
  highlightWalls,
  withDropped
} from '../highlights'
import { cleanBody } from '../jsonBody'
import { imageUrl, PROFILE_SIZE } from '../media/imageUrls'
import type { MediaContext } from '../media/mediaContext'
import { stillUrl } from '../media/stills'
import { warmVideoStills } from '../media/videoStills'
import { bracketAnchors, type PlacementVideo } from '../media/wallTimeline'
import { setAudit } from '../middleware/withAudit'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { maySeeAge } from '../people/guardians'
import { gumboIdsOfUsers } from '../scoring/gumboIds'
import {
  countedDivision,
  elsewhereDivisions,
  statDivisionJoin,
  statDivisionOn
} from '../seasons/crossDivision'
import { highlightSettings } from '../settings'
import { notifyLiveGamesRenamed } from '../socket/gameChanges'
import { playerFilterOf } from '../stats/rows'
import {
  addExistingRosterPlayer,
  type ExistingAdd
} from '../teams/addExistingPlayer'
import { createRosterPlayer } from '../teams/addPlayers'
import { teamRoster } from '../teams/teamRoster'
import { ageBandOfUser } from '../users/age'
import { refuseDeleted } from '../users/deleted'
import { gumboIdOf } from '../users/insertUser'
import { gameNames } from '../users/nameBook'
import { readerOf } from '../users/readerNames'

/**
 * One person: their picture, their name, how they bat and throw, and the teams
 * they have played for.
 *
 * The teams travel with the person because the filter on their stats is built
 * from them — division, team and year are exactly the three things this list
 * knows — so narrowing a page costs no second request.
 *
 * **No jersey number on the person.** A number belongs to a player *on a
 * team* (`memberships.jersey`), so it travels only inside a `teams[]` row,
 * beside the team it was worn for, with that team's positions. Nothing about
 * the person carries one: that is how a number ends up on a card that has to
 * choose between a child's two.
 */
export function playerRoutes(
  db: Kysely<Database>,
  media: MediaContext,
  /**
   * Where team rosters' cores are kept: read through after a write commits,
   * never inside one.
   */
  rosterCache?: ValkeyCache
): Router {
  const router = Router()

  router.get(
    '/players/:userId',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const userId = userIdParam(req.params.userId)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)

      const user = await db
        .selectFrom('users')
        .select([
          'id',
          'display_name as displayName',
          'first_name as firstName',
          'last_name as lastName',
          'avatar_path as avatarPath',
          'bats',
          'throws',
          'birth_year as birthYear',
          'birth_month as birthMonth',
          'merged_into as mergedInto'
        ])
        .where('id', '=', userId)
        .executeTakeFirst()
      if (user == null) throw notFound()

      // A merged account is closed rather than deleted, and its plays now
      // belong to the person it was merged into. Follow the link rather than
      // showing a page whose stats moved out from under it.
      if (user.mergedInto != null) {
        res.redirect(
          303,
          `/api/v1/players/${encodeURIComponent(user.mergedInto)}`
        )
        return
      }

      const person = await onePerson(db, userId)
      const teams = await teamsOf(db, person.userIds)

      // The same rule as every other read: you may see somebody if you can
      // already see a team they are on, or a division opened up to you. Their
      // own page is always theirs, and their guardian's: every team they
      // have played for, the ones they have left included.
      const ownPage =
        userId === actor.userId ||
        (await guardsPerson(db, scopes, actor.userId, person))
      if (!canSeePerson(scopes, ownPage, teams)) {
        throw notFound()
      }

      // A page opened for a team the reader can see the player on shows the
      // name that team's roster already shows them. Anything else asked for
      // is ignored: a client never picks a wider name than the server would.
      const teamForPage = async (
        forTeam: string | undefined
      ): Promise<string | undefined> => {
        if (forTeam == null) return undefined
        const team = teams.find(held => held.teamId === forTeam)
        if (team == null || !(ownPage || canSeePlayedFor(scopes, team)))
          return undefined
        return (await teamsPlayedOnNow(db, person.userIds)).includes(forTeam)
          ? forTeam
          : undefined
      }

      // In full for whoever may see it in full (`mayViewFullName`), and the
      // public format for everybody else. Whether the name field is offered
      // is `mayEditName`, which seeing never grants: the halves are only
      // behind `/name` below, for the person editing them.
      const mayView = await mayViewFullName(
        db,
        actor.userId,
        userId,
        { isAdmin: actor.isAdmin },
        new Map([[userId, person]])
      )
      const mayEdit = await mayEditName(
        db,
        actor.userId,
        userId,
        { isAdmin: actor.isAdmin },
        { player: person }
      )
      // The birth month only for those who may change it: site
      // administrators and the player's guardians. Only an administrator
      // may clear it.
      const birthMonth = (await maySeeAge(db, actor, userId))
        ? {
            birthMonth:
              user.birthYear == null || user.birthMonth == null
                ? null
                : birthMonthText(user.birthYear, user.birthMonth),
            ageBand: (await ageBandOfUser(db, userId, new Date())) ?? 'unknown',
            mayClearAge: actor.isAdmin
          }
        : {}

      res.json({
        userId,
        gumboId: await gumboIdOf(db, userId),
        name: (
          await publicNames(
            db,
            [
              {
                person: { ...user, id: userId },
                teamId: await teamForPage(
                  typeof req.query.forTeam === 'string'
                    ? req.query.forTeam
                    : undefined
                )
              }
            ],
            // Whether the actor reads this name in full is `mayView`.
            { reader: readerOf(actor), readsFull: mayView ? [userId] : [] }
          )
        ).get(userId),
        /** Whether to offer this person the name field at all. */
        canEditName: mayEdit,
        openAddTeams: (await openAddTeams(db, person.userIds)).filter(id => {
          const team = teams.find(held => held.teamId === id)
          return team != null && (ownPage || canSeePlayedFor(scopes, team))
        }),
        /**
         * How this person may invite a guardian of the player: as a guardian,
         * with no sending team; from a team they coach, while the player has
         * no guardian; or not at all.
         */
        guardianInviteAs: await guardianInviteAs(db, actor, userId),
        avatarUrl: imageUrl(media.space, user.avatarPath, PROFILE_SIZE),
        bats: user.bats,
        throws: user.throws,
        ...birthMonth,
        teams: teams
          .filter(team => ownPage || canSeePlayedFor(scopes, team))
          .map(({ logoPath, ...team }) => ({
            ...team,
            logoUrl: imageUrl(media.space, logoPath)
          }))
      })
    })
  )

  /**
   * The name in full, for the one thing it is for: changing it.
   *
   * A separate request, deliberately, so that reading a player's page cannot
   * carry a surname to a screen by accident. A parent, the team's staff or
   * a site administrator opening the name field asks for it; everybody else
   * is answered 404, and the page they were reading never had it.
   */
  router.get(
    '/players/:userId/name',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const userId = userIdParam(req.params.userId)

      const person = await onePerson(db, userId)
      const mayEdit = await mayEditName(
        db,
        actor.userId,
        userId,
        { isAdmin: actor.isAdmin },
        { player: person }
      )
      if (!mayEdit) throw notFound()

      // A closed row's name is not the one anybody should be editing: send
      // the editor on to the row still open, as the player page does. Only
      // after the check above, so a refused asker gets the same 404 for a
      // closed row as for an open one, and learns nothing of who may ask.
      // A cycle, or a chain longer than `onePerson` walks, ends on a row that
      // is still closed; sending the editor there would go round in circles,
      // so the row asked about answers for itself.
      if (person.userId !== userId) {
        const end = await db
          .selectFrom('users')
          .select(['merged_into as mergedInto'])
          .where('id', '=', person.userId)
          .executeTakeFirst()
        if (end != null && end.mergedInto == null) {
          res.redirect(
            303,
            `/api/v1/players/${encodeURIComponent(person.userId)}/name`
          )
          return
        }
      }

      const user = await db
        .selectFrom('users')
        .select([
          'id',
          'display_name as displayName',
          'first_name as firstName',
          'last_name as lastName'
        ])
        .where('id', '=', userId)
        .executeTakeFirst()
      if (user == null) throw notFound()

      res.json({
        userId,
        displayName: user.displayName,
        firstName: user.firstName,
        lastName: user.lastName
      })
    })
  )

  /**
   * Every highlight this player is credited on, across every game they have
   * ever played, newest first.
   *
   * The opposite question from the one a game asks. A game's highlights are
   * every play in one video; these are one person's plays in forty videos, so
   * the work is done the other way round: find the plays, group them by the
   * video that covers them, and run the same timing arithmetic per video.
   *
   * The timing is not reimplemented here. `withDropped` holds the lag, the
   * per-event lead, the nudge and the video's own clock correction — four
   * settings that move together — and a second copy of that arithmetic is a
   * second answer to where a play is.
   */
  router.get(
    '/players/:userId/highlights',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const userId = userIdParam(req.params.userId)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      const limit = limitOf(req.query.limit)
      const before = highlightPlaceOf(req.query.before)
      // The same division, team and year the page's stats are narrowed to, so
      // the Videos tab and the Stats tab answer one question.
      const filter = playerFilterOf(req.query)

      // Every row that is this person, because a merge closes a row without
      // moving what was written under it.
      const person = await onePerson(db, userId)
      // Their own plays, and their guardian's child's, from every team.
      const ownPlays =
        person.userIds.includes(actor.userId) ||
        (await guardsPerson(db, scopes, actor.userId, person))

      // The plays this person is credited on. The credit is what the row is
      // drawn from, so the credit is what is searched: `event_players` says
      // somebody was named on a play, which is not the same as somebody having
      // done something worth watching.
      const creditsByEvent = await creditsForPlayer(db, person.userId)
      const creditedIds = await gumboIdsOfUsers(db, person.userIds)
      // Games their part in was withdrawn from are not on their record.
      const withdrawn = await withdrawnGames(db, person.userIds)
      // A team filter is the team they played for, as on their stats: a play
      // whose credit names another team of theirs is that team's, even in a
      // game against this one. A credit with no team leaves it to the game.
      // The teams are kept for the division filter, which asks the same.
      const creditedTeams = new Map<string, Array<string | null>>()
      const eventIds = [...creditsByEvent]
        .filter(([eventId, credits]) => {
          const teams = new Set(
            credits
              .filter(
                outcome =>
                  outcome.creditUserId != null &&
                  creditedIds.includes(outcome.creditUserId)
              )
              .map(outcome => outcome.teamId)
          )
          teams.delete(null)
          creditedTeams.set(eventId, teams.size === 0 ? [null] : [...teams])
          if (filter.teamId == null) return true
          return teams.size === 0 || teams.has(filter.teamId)
        })
        .map(([eventId]) => eventId)
      if (eventIds.length === 0) {
        res.json({ highlights: [], nextBefore: null, withoutVideo: 0 })
        return
      }

      let plays = db
        .selectFrom('events')
        .innerJoin('games', 'games.id', 'events.gameId')
        .select([
          ...HIGHLIGHT_EVENT_COLUMNS,
          'events.gameId as gameId',
          'games.home_team_id as homeTeamId',
          'games.away_team_id as awayTeamId',
          'games.division_id as divisionId',
          'games.ingest_status as ingestStatus'
        ])
        // One array parameter: a person's plays can outnumber a statement's 65535.
        .where(sql<boolean>`events.id = any(${eventIds}::text[])`)
        .where('events.hidden', '=', false)
        .where('events.startTime', 'is not', null)
        .$if(withdrawn.length > 0, query =>
          query.where('events.gameId', 'not in', withdrawn)
        )
      // Narrowed before the page is cut, so a filtered page is as full as an
      // unfiltered one and `nextBefore` pages through the filtered plays.
      const { divisionId, teamId, year } = filter
      if (divisionId != null) {
        // A play counts where a line of a team its credits name counts
        // (`statDivision`), and in its game's division when they name none.
        // With a team as well, the team's plays in games filed in the
        // division are in it too, as on their stats.
        const credited = eventIds.flatMap(eventId =>
          (creditedTeams.get(eventId) ?? [null]).map(team => ({
            eventId,
            team
          }))
        )
        // Worked out once, as one set over every credited play, not for
        // each play of each batch the page reads.
        const counting = await sql<{ id: string }>`
          select distinct credit.event_id as id
          from unnest(${credited.map(each => each.eventId)}::text[],
                      ${credited.map(each => each.team)}::text[])
            as credit(event_id, team_id)
          join events on events.id = credit.event_id
          join games on games.id = events."gameId"
          left join ${statDivisionJoin(
            await elsewhereDivisions(db, { divisionId }),
            'credit_member'
          )}
            on ${statDivisionOn('credit_member', sql.ref('credit.team_id'))}
          where ${countedDivision('credit_member')} = ${divisionId}`.execute(db)
        const counts = sql<boolean>`events.id = any(${counting.rows.map(row => row.id)}::text[])`
        plays = plays.where(
          teamId == null
            ? counts
            : sql<boolean>`(${counts} or games.division_id = ${divisionId})`
        )
      }
      if (teamId != null) {
        plays = plays.where(eb =>
          eb.or([
            eb('games.home_team_id', '=', teamId),
            eb('games.away_team_id', '=', teamId)
          ])
        )
      }
      if (year != null) {
        plays = plays
          .where('games.start_at', '>=', new Date(Date.UTC(year, 0, 1)))
          .where('games.start_at', '<', new Date(Date.UTC(year + 1, 0, 1)))
      }

      // JavaScript sees a start to the millisecond, and `nextBefore` holds
      // what it sees, so the plays are read that way too.
      const start = sql<Date>`date_trunc('milliseconds', events."startTime")`
      const playId = sql<string>`events.id collate "C"`
      type PlayRow = Awaited<ReturnType<typeof plays.execute>>[number]
      const readPlays = async (
        from: HighlightPlace | undefined,
        size: number
      ): Promise<PlayRow[]> =>
        await (
          from == null
            ? plays
            : plays
                .where(
                  from.id == null
                    ? sql<boolean>`${start} < ${from.at}::timestamptz`
                    : sql<boolean>`(${start}, ${playId}) < (${from.at}::timestamptz, ${from.id}::text collate "C")`
                )
                // The same bound on the start as stored: one that reads as
                // that millisecond or earlier is before the next.
                .where(
                  sql<Date>`events."startTime"`,
                  '<',
                  new Date(from.at.getTime() + 1)
                )
        )
          .orderBy(start, 'desc')
          .orderBy(playId, 'desc')
          .limit(size)
          .execute()

      const sees = (row: PlayRow): boolean =>
        scopes.isAdmin ||
        ownPlays ||
        scopes.teamIds.has(row.homeTeamId) ||
        scopes.teamIds.has(row.awayTeamId) ||
        (row.divisionId != null && scopes.divisionIds.has(row.divisionId))

      const settings = await highlightSettings(db)
      const standings = await teamStandings(db)

      interface Row {
        eventId: string
        gameId: string
        videoId: string
        teamId: string | null
        teamName: string | null
        outcome: string
        title: string
        tag: string | null
        playAt: string
        startOffsetSec: number
        playOffsetSec: number
        endOffsetSec: number
        startWallMs: number
        playWallMs: number
        endWallMs: number
        stillUrl: string
        storage: 'peertube' | 'local' | 'spaces'
        /** Only for cutting its still; never sent. */
        spaceSecret: string | null
      }
      const now = Date.now()

      /** The plays of `visible` that have something to show, by play. */
      const highlightsOf = async (
        visible: PlayRow[]
      ): Promise<Map<string, Row>> => {
        // A game whose plays did not add up is not offered as highlights until
        // somebody has accepted it: a wrong seek is worse than none. The same
        // rule the game's own highlight list follows.
        const usable = visible.filter(
          row => row.ingestStatus !== 'scoreMismatch'
        )
        const shown = new Map<string, Row>()
        if (usable.length === 0) return shown

        const videos = await db
          .selectFrom('videos')
          .select([
            'id',
            'game_id as gameId',
            'kind',
            'storage',
            'space_secret as spaceSecret',
            'start_at as startAt',
            'sync_offset_sec as syncOffsetSec',
            'duration_sec as durationSec'
          ])
          .where(
            'game_id',
            'in',
            usable.map(row => row.gameId)
          )
          // The videos the game page shows, as its own list has them: a
          // recording replaced by another is hidden, and a highlight
          // named on it would open on a video that page never offers.
          .where('hidden', '=', false)
          .where(isRealVideo)
          // The program file first, which is the one a game is watched
          // on. Not `kind` alone: alphabetically, `live` comes first.
          .orderBy(eb =>
            eb.case().when('kind', '=', 'program').then(0).else(1).end()
          )
          .orderBy('kind')
          .execute()

        // One book for the games of the batch, each game's players named over
        // its own players, as the game's own highlights name them.
        const books = await gameNames(
          db,
          usable.map(row => row.gameId),
          { reader: readerOf(actor) }
        )
        const names = await teamNames(
          db,
          usable.flatMap(row => [row.homeTeamId, row.awayTeamId])
        )

        // The plays this person has a part in, each with its game's videos.
        const candidates = usable.flatMap(row => {
          const credits = creditsByEvent.get(row.id) ?? []
          // The play's credits for this person, by any of their rows.
          const mine = credits.filter(
            outcome =>
              outcome.creditUserId != null &&
              creditedIds.includes(outcome.creditUserId)
          )
          if (mine.length === 0) return []
          const event = highlightEvent(row, credits, id =>
            books.get(row.gameId)?.nameOf(id)
          )
          const covering = videos.filter(item => item.gameId === row.gameId)
          return [{ row, mine, event, covering }]
        })
        // One anchor read for the batch: every play's moments and stretch
        // on every video of its game, whatever the number of videos.
        const walls = new Map<string, number[]>()
        const spans = new Map<string, Array<[number, number]>>()
        for (const { event, covering } of candidates) {
          const moments = highlightWalls([event], settings)
          const stretches = highlightSpans([event], settings)
          for (const video of covering) {
            const heldWalls = walls.get(video.id)
            if (heldWalls == null) walls.set(video.id, [...moments])
            else heldWalls.push(...moments)
            const heldSpans = spans.get(video.id)
            if (heldSpans == null) spans.set(video.id, [...stretches])
            else heldSpans.push(...stretches)
          }
        }
        const placements = await bracketAnchors(
          db,
          videos
            .filter(video => spans.has(video.id))
            .map(video => ({
              video: placementVideoOf(video),
              walls: walls.get(video.id) ?? [],
              spans: spans.get(video.id) ?? []
            }))
        )

        for (const { row, mine, event, covering } of candidates) {
          // The video that was running when the play happened, in the order
          // above: the program file first. A recording with no picture of the
          // moment (a hole, or before or after it) gives way to the next.
          for (const video of covering) {
            const computed = withDropped(
              [event],
              {
                ...placementVideoOf(video),
                placement: placements.get(video.id)
              },
              settings,
              standings
            )
            const highlight = computed.highlights[0]
            if (highlight == null) continue

            const outcome = mine[0]
            const teamId =
              (outcome as { teamId?: string | null }).teamId ?? null
            shown.set(row.id, {
              eventId: row.id,
              gameId: row.gameId,
              videoId: video.id,
              teamId,
              teamName: teamId == null ? null : (names.get(teamId) ?? null),
              outcome: outcomeName(outcome),
              title: highlight.title,
              tag: highlight.tag ?? null,
              playAt: highlight.playAt.toISOString(),
              startOffsetSec: highlight.startOffsetSec,
              playOffsetSec: highlight.playOffsetSec,
              endOffsetSec: highlight.endOffsetSec,
              startWallMs: highlight.startWallMs,
              playWallMs: highlight.playWallMs,
              endWallMs: highlight.endWallMs,
              stillUrl: stillUrl(media, video.id, highlight.playOffsetSec, now),
              storage: video.storage,
              spaceSecret: video.spaceSecret
            })
            // One row per play: the first video that covers it is the one the
            // list opens, and the same moment twice is two thumbnails of one
            // piece of video.
            break
          }
        }
        return shown
      }

      // A page is `limit` rows that survive everything above, so plays are
      // read in growing batches until a row past the page turns up, which
      // says there is another, or the list ends. A long run of plays nobody
      // can show stops at the scan's cap with `nextBefore` set, however short
      // the page, and the next request reads on from there.
      const out: Row[] = []
      let seen = 0
      let scanned = 0
      let place = before
      let nextBefore: string | null = null
      let ended = false
      let size = limit + 1
      while (nextBefore == null && !ended) {
        const batch = await readPlays(place, size)
        const shown = await highlightsOf(batch.filter(sees))
        for (const row of batch) {
          const highlight = shown.get(row.id)
          // A full page has a play in it, so `place` is one read here.
          if (highlight != null && out.length === limit && place != null) {
            nextBefore = placeText(place)
            break
          }
          place = { at: new Date(row.startTime!), id: row.id }
          scanned++
          if (sees(row)) seen++
          if (highlight != null) out.push(highlight)
        }
        ended = batch.length < size
        if (!ended && scanned >= HIGHLIGHT_SCAN_MOST && place != null) {
          nextBefore ??= placeText(place)
        }
        size = Math.min(size * 2, HIGHLIGHT_SCAN_MOST - scanned)
      }

      res.json({
        highlights: out.map(({ storage, spaceSecret, ...rest }) => rest),
        /** The `before` to ask for the next page with. */
        nextBefore,
        /**
         * Plays of theirs that no recording covers. Counted rather than shown:
         * `no highlights` and `no camera was there` are different answers, and
         * a child who played all season reads the first as being left out.
         */
        withoutVideo: seen - out.length
      })

      // Answered first, then the frames are cut, and only for the page just
      // sent. Cutting two hundred stills to draw a list somebody scrolls five
      // rows of is a minute of a server's life spent on nothing.
      const byVideo = new Map<string, Row[]>()
      for (const row of out) {
        const held = byVideo.get(row.videoId)
        if (held == null) byVideo.set(row.videoId, [row])
        else held.push(row)
      }
      for (const [videoId, rows_] of byVideo) {
        warmVideoStills(
          media,
          rows_[0].storage,
          videoId,
          rows_[0].spaceSecret,
          rows_
        ).catch(() => undefined)
      }
    })
  )

  /**
   * Creates a player on the team: a user who cannot sign in, and a player
   * membership. The named Create Player form uses this. A person made here
   * can be merged later, because they are a real user rather than a name
   * that exists only inside one game.
   *
   * A coach, assistant or scorekeeper of the team, or a site administrator
   * (`canManageRoster`). Anybody else is answered 404. The team must exist.
   * Hands are marked `manual`. The answer is the new player's roster entry,
   * including the whole name, the same shape `GET /teams/:teamId/roster`
   * lists for a roster manager.
   */
  router.post(
    '/teams/:teamId/roster-players',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const teamId = pathParam(req.params.teamId)
      const roles = await roleScopes(db, actor.userId, actor.isAdmin)
      if (!canManageRoster(roles, teamId)) throw notFound()
      const team = await db
        .selectFrom('teams')
        .select('id')
        .where('id', '=', teamId)
        .executeTakeFirst()
      if (team == null) throw notFound()

      const asked = cleanBody(asRosterPlayerBody, req.body)
      const call = idempotentCallOf(req, actor.userId)
      if ('existing' in asked) {
        // An existing player, by their user id. The entry names them as the
        // caller may read them; the halves are the roster's to read.
        const existingEntry = async (result: ExistingAdd): Promise<Answer> => {
          if (result.kind === 'pending')
            return {
              status: 202,
              body: { pending: { requestId: result.requestId } }
            }
          const roster = await teamRoster(
            db,
            media.space,
            teamId,
            false,
            undefined,
            rosterCache,
            readerOf(actor),
            await visibleScopes(db, actor.userId, actor.isAdmin)
          )
          const entry = roster.find(row => row.userId === result.userId)
          if (entry == null) throw notFound()
          return result.kind === 'unchanged'
            ? { status: 200, body: { ...entry, unchanged: true } }
            : {
                status: 201,
                body: {
                  ...entry,
                  ...(result.requestId == null
                    ? {}
                    : {
                        notice: {
                          requestId: result.requestId,
                          told: result.told
                        }
                      })
                }
              }
        }
        const answer = await answerOnce(db, call, {
          write: async claim => {
            const result = await addExistingRosterPlayer(
              db,
              actor,
              teamId,
              asked.existing,
              claim == null
                ? undefined
                : async (trx, made) => {
                    await claim(trx, { resultId: existingResultId(made) })
                  }
            )
            if (result.kind !== 'unchanged')
              setAudit(res.locals, {
                entityType: 'rosterPlayer',
                entityId: result.userId,
                after: { teamId, ...asked.existing, kind: result.kind }
              })
            return await existingEntry(result)
          },
          rebuild: async held =>
            await existingEntry(existingResultOf(held.resultId!))
        })
        res.status(answer.status).json(answer.body)
        return
      }
      const player = asked.player
      // The entry as a roster manager reads it, after the player committed.
      const entryOf = async (userId: string): Promise<Answer> => {
        const roster = await teamRoster(
          db,
          media.space,
          teamId,
          true,
          undefined,
          rosterCache,
          readerOf(actor),
          await visibleScopes(db, actor.userId, actor.isAdmin)
        )
        const entry = roster.find(row => row.userId === userId)
        if (entry == null) throw notFound()
        return { status: 201, body: entry }
      }
      const answer = await answerOnce(db, call, {
        write: async claim => {
          const userId = await createRosterPlayer(
            db,
            teamId,
            player,
            claim == null
              ? undefined
              : async (trx, made) => {
                  await claim(trx, { resultId: made })
                }
          )
          setAudit(res.locals, {
            entityType: 'rosterPlayer',
            entityId: userId,
            after: { teamId, userId, ...player }
          })
          return await entryOf(userId)
        },
        // The player was made and its answer never stored: read it again.
        rebuild: async held => await entryOf(held.resultId!)
      })
      res.status(answer.status).json(answer.body)
    })
  )

  /**
   * What a roster manager sets for one player on one team: the jersey and
   * positions belong to this team; the name and how they bat and throw belong
   * to the player and read the same on every team.
   *
   * A coach, assistant or scorekeeper of the team (set on it, or on its
   * division or league), an administrator of any of those, a guardian of the
   * player, and a site administrator (`mayManagePlayer`). Anybody else, and
   * anybody who is not a player on this team, is answered 404: the question
   * "may I change this?" is not asked of a page nobody offered. Preserve
   * canManageRoster's intentional scorekeeper exception: they may be the only
   * person responsible for maintaining the roster.
   *
   * Setting either hand marks it `manual`, so the next roster import
   * leaves the roster manager's answer alone. The answer is the player's roster
   * entry as it now reads, the same shape `GET /teams/:teamId/roster` lists.
   */
  router.put(
    '/teams/:teamId/players/:userId/settings',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const teamId = pathParam(req.params.teamId)
      const userId = userIdParam(req.params.userId)
      const { place, body } = await db.transaction().execute(async trx => {
        await lockPlayerEdits(trx)
        await lockTeams(trx, [teamId])
        if (!(await mayManagePlayer(trx, actor, userId, teamId)))
          throw notFound()
        const place = await trx
          .selectFrom('memberships')
          .innerJoin('users', 'users.id', 'memberships.user_id')
          .select([
            'memberships.id as membershipId',
            'memberships.jersey as jersey',
            'memberships.positions as positions',
            'users.bats as bats',
            'users.throws as throws',
            'users.first_name as firstName',
            'users.last_name as lastName',
            'users.display_name as displayName'
          ])
          .where('memberships.team_id', '=', teamId)
          .where('memberships.user_id', '=', userId)
          .where('memberships.is_player', '=', true)
          .where('users.merged_into', 'is', null)
          // Imports also lock the account before changing its memberships.
          .forNoKeyUpdate('users')
          .executeTakeFirst()
        if (place == null) throw notFound()

        const body = cleanBody(asPlayerSettings, req.body)
        // The jersey and positions are the team's; the rest is the person's.
        const touchesPerson =
          body.name !== undefined ||
          body.bats !== undefined ||
          body.throws !== undefined
        if (touchesPerson) await refuseDeleted(trx, userId)
        const mayEdit =
          touchesPerson &&
          (await mayEditName(trx, actor.userId, userId, {
            isAdmin: actor.isAdmin
          }))
        if (body.name !== undefined && !mayEdit) throw notFound()
        // Held only through an add that can still be rejected: a rejection
        // could not undo a change to them.
        if (
          (body.bats !== undefined || body.throws !== undefined) &&
          !mayEdit &&
          (await heldByOpenAdd(
            trx,
            teamId,
            (await onePerson(trx, userId)).userIds
          ))
        )
          throw forbidden(
            'How they bat and throw are their own while their side may reject this add'
          )

        if (body.jersey !== undefined || body.positions !== undefined) {
          await trx
            .updateTable('memberships')
            .set({
              ...(body.jersey === undefined ? {} : { jersey: body.jersey }),
              ...(body.positions === undefined
                ? {}
                : { positions: body.positions })
            })
            .where('id', '=', place.membershipId)
            .execute()
        }
        if (
          body.bats !== undefined ||
          body.throws !== undefined ||
          body.name !== undefined
        ) {
          await trx
            .updateTable('users')
            .set({
              ...(body.bats === undefined ? {} : { bats: body.bats }),
              ...(body.throws === undefined ? {} : { throws: body.throws }),
              ...(body.bats === undefined && body.throws === undefined
                ? {}
                : { bats_source: 'manual' }),
              ...(body.name === undefined
                ? {}
                : {
                    first_name:
                      body.name.firstName === '' ? null : body.name.firstName,
                    last_name:
                      body.name.lastName === '' ? null : body.name.lastName,
                    display_name: [body.name.firstName, body.name.lastName]
                      .filter(Boolean)
                      .join(' ')
                  }),
              updated_at: new Date()
            })
            .where('id', '=', userId)
            .execute()
        }
        // The games they are playing in are named again for their viewers.
        if (body.name !== undefined)
          await notifyLiveGamesRenamed(trx, { users: [userId] })
        return { place, body }
      })

      const before = {
        teamId,
        ...(body.name === undefined
          ? {}
          : {
              name: { firstName: place.firstName, lastName: place.lastName },
              displayName: place.displayName
            }),
        jersey: place.jersey,
        positions: place.positions,
        bats: place.bats,
        throws: place.throws
      }
      setAudit(res.locals, {
        entityType: 'playerSettings',
        entityId: userId,
        before,
        after: {
          ...before,
          ...body,
          ...(body.name === undefined
            ? {}
            : {
                displayName: [body.name.firstName, body.name.lastName]
                  .filter(Boolean)
                  .join(' ')
              })
        }
      })

      const roster = await teamRoster(
        db,
        media.space,
        teamId,
        true,
        actor,
        rosterCache,
        readerOf(actor),
        await visibleScopes(db, actor.userId, actor.isAdmin)
      )
      const entry = roster.find(row => row.userId === userId)
      if (entry == null) throw notFound()
      res.json(entry)
    })
  )

  /**
   * How a player bats and throws, which is theirs on every team, asked about
   * the person rather than their place on one team: what a guardian sets
   * from Home.
   *
   * A guardian of the player, a coach, assistant or scorekeeper of any team
   * they play on, or its administrator, and a site administrator
   * (`mayManagePlayer` without a team). Anybody else,
   * and a row closed into another, is answered 404. `jersey` and `positions`
   * belong to a team and are refused here with 400, as is a body that changes
   * nothing. Setting either hand marks it `manual`, as the team's settings
   * do, and is audited the same way.
   */
  router.put(
    '/players/:userId/settings',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const userId = userIdParam(req.params.userId)
      if (!(await mayManagePlayer(db, actor, userId, null))) throw notFound()
      await refuseDeleted(db, userId)

      const user = await db
        .selectFrom('users')
        .select(['bats', 'throws'])
        .where('id', '=', userId)
        .where('merged_into', 'is', null)
        .executeTakeFirst()
      if (user == null) throw notFound()

      const body = cleanBody(asPersonSettings, req.body)
      const after = await db
        .updateTable('users')
        .set({
          ...(body.bats === undefined ? {} : { bats: body.bats }),
          ...(body.throws === undefined ? {} : { throws: body.throws }),
          bats_source: 'manual',
          updated_at: new Date()
        })
        .where('id', '=', userId)
        .returning(['bats', 'throws'])
        .executeTakeFirstOrThrow()

      setAudit(res.locals, {
        entityType: 'playerSettings',
        entityId: userId,
        before: { bats: user.bats, throws: user.throws },
        after: { bats: after.bats, throws: after.throws }
      })
      res.json({ userId, bats: after.bats, throws: after.throws })
    })
  )

  return router
}

/** Twenty at a time, and never more than fifty however hard somebody asks. */
function limitOf(raw: unknown): number {
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return 20
  return Math.min(Math.max(1, Math.floor(value)), 50)
}

/** Where a page of a player's highlights stops: a start, and the play on it. */
interface HighlightPlace {
  at: Date
  /** Missing on the bare time an older client holds. */
  id?: string
}

/** The plays one request reads looking for a full page. */
const HIGHLIGHT_SCAN_MOST = 500

function placeText(place: HighlightPlace): string {
  const at = place.at.toISOString()
  return place.id == null ? at : `${at}|${place.id}`
}

/** `<iso>|<id>`, or a bare time. Anything else is a 400. */
function highlightPlaceOf(raw: unknown): HighlightPlace | undefined {
  if (raw === undefined || raw === '') return undefined
  const text = typeof raw === 'string' ? raw : ''
  const mark = text.indexOf('|')
  const id = mark < 0 ? undefined : text.slice(mark + 1)
  const at = new Date(mark < 0 ? text : text.slice(0, mark))
  if (Number.isNaN(at.getTime()) || id === '' || id === 'undefined')
    throw badRequest('before must be a time, or a nextBefore this list gave')
  return { at, id }
}

export interface PlayerTeam {
  teamId: string
  teamName: string
  /** The team's logo in the Space, which a page signs into `logoUrl`. */
  logoPath: string | null
  divisionId: string | null
  divisionName: string | null
  divisionYear: number | null
  /** Their number on this team; null on a team they only have stats for. */
  jersey: string | null
  /** Where they play on this team; empty on a team they only have stats for. */
  positions: string[]
  /**
   * Whether they play on this team now: a player's membership of it, on any
   * of their rows. False on a team they only have stats for, such as one they
   * have left. Read by `teamsPlayedOnNow`, the test `mayManagePlayer` makes
   * of a team.
   */
  current: boolean
  /**
   * True when every stat line that makes this a team of theirs is from a game
   * they played as a pool player, an existing player added for that game
   * only: such a team counts for their stats, and gives nobody their page.
   * Absent otherwise.
   */
  viaPool?: true
}

/**
 * Every team this person has played for, and in which division.
 *
 * Two sources, because neither is complete on its own: a membership is a team
 * they were put on, and a stats row is a team they actually batted for. A
 * child imported from a roster has the first without the second until their
 * games are ingested; a child who appears only in an opponent's play-by-play
 * can have the second without the first.
 *
 * A team appears once for each division it is in, belongs to or played in, and
 * without a division only when it has none. Each row carries the jersey and positions of
 * their membership on that team, which a stats row has no way to know, and
 * whether they play there now.
 */
export async function teamsOf(
  db: Kysely<Database>,
  userIds: string[]
): Promise<PlayerTeam[]> {
  // Every row that is this person: a child on five teams was five imports,
  // and the teams of the four that were closed are still theirs.
  if (userIds.length === 0) return []
  // A team's divisions: those it competes in, and those it belongs to.
  const teamDivisions = db
    .selectFrom('division_teams')
    .select(['division_id', 'team_id'])
    .union(
      db.selectFrom('division_team_parents').select(['division_id', 'team_id'])
    )
    .as('team_divisions')
  const fromMemberships = await db
    .selectFrom('memberships')
    .innerJoin('teams', 'teams.id', 'memberships.team_id')
    .leftJoin(teamDivisions, 'team_divisions.team_id', 'memberships.team_id')
    .leftJoin('divisions', 'divisions.id', 'team_divisions.division_id')
    .select([
      'memberships.team_id as teamId',
      'memberships.user_id as userId',
      'memberships.jersey as jersey',
      'memberships.positions as positions',
      'teams.name as teamName',
      'teams.logo_path as logoPath',
      'divisions.id as divisionId',
      'divisions.name as divisionName',
      'divisions.year as divisionYear'
    ])
    .where('memberships.user_id', 'in', userIds)
    .where('memberships.is_player', '=', true)
    .where('teams.merged_into', 'is', null)
    .execute()

  // The stat lines themselves, which the stats builder rewrites whenever a
  // game's plays change, so a team they batted for yesterday is here today.
  const fromPlays = await db
    .selectFrom('game_player_stats')
    .innerJoin('gumbo_ids', 'gumbo_ids.gumbo_id', 'game_player_stats.gumbo_id')
    .innerJoin('games', 'games.id', 'game_player_stats.game_id')
    .innerJoin('teams', 'teams.id', 'game_player_stats.team_id')
    .leftJoin('divisions', 'divisions.id', 'games.division_id')
    .select([
      'teams.id as teamId',
      'teams.name as teamName',
      'teams.logo_path as logoPath',
      'divisions.id as divisionId',
      'divisions.name as divisionName',
      'divisions.year as divisionYear',
      eb =>
        eb
          .exists(
            eb
              .selectFrom('game_guest_details')
              .select('game_guest_details.game_id')
              .whereRef(
                'game_guest_details.game_id',
                '=',
                'game_player_stats.game_id'
              )
              .where('game_guest_details.user_id', 'in', userIds)
              .where('game_guest_details.pool', '=', true)
          )
          .as('pool')
    ])
    .distinct()
    .where('gumbo_ids.user_id', 'in', userIds)
    .where('teams.merged_into', 'is', null)
    // A game their part in was withdrawn from makes nobody's team theirs.
    .where(eb =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('game_withdrawn_players')
            .select('game_withdrawn_players.game_id')
            .whereRef(
              'game_withdrawn_players.game_id',
              '=',
              'game_player_stats.game_id'
            )
            .where('game_withdrawn_players.user_id', 'in', userIds)
        )
      )
    )
    .execute()

  // Their place on each team. One person can be on a team under two rows
  // until a merge tidies it up; the open row (first in `userIds`) speaks
  // first, and a closed row fills in only what the open one left blank.
  const places = new Map<
    string,
    { jersey: string | null; positions: string[] }
  >()
  const byRow = [...fromMemberships].sort(
    (a, b) => userIds.indexOf(a.userId) - userIds.indexOf(b.userId)
  )
  for (const row of byRow) {
    const place = places.get(row.teamId) ?? { jersey: null, positions: [] }
    places.set(row.teamId, {
      jersey: place.jersey ?? row.jersey,
      positions: place.positions.length > 0 ? place.positions : row.positions
    })
  }

  const playing = new Set(await teamsPlayedOnNow(db, userIds))
  const byKey = new Map<string, PlayerTeam>()
  // A team is theirs through a pool game alone only while every line for it
  // is one, and no membership makes it theirs.
  const poolOnly = new Map<string, boolean>()
  for (const row of fromPlays) {
    const key = `${row.teamId} ${row.divisionId ?? ''}`
    poolOnly.set(key, (poolOnly.get(key) ?? true) && row.pool === true)
  }
  const poolTeam = (teamId: string, key: string): boolean =>
    !fromMemberships.some(row => row.teamId === teamId) &&
    poolOnly.get(key) === true
  for (const row of [...fromPlays, ...fromMemberships]) {
    const place = places.get(row.teamId)
    const key = `${row.teamId} ${row.divisionId ?? ''}`
    byKey.set(key, {
      teamId: row.teamId,
      teamName: row.teamName,
      logoPath: row.logoPath,
      divisionId: row.divisionId,
      divisionName: row.divisionName,
      divisionYear: row.divisionYear,
      jersey: place?.jersey ?? null,
      positions: place?.positions ?? [],
      current: playing.has(row.teamId),
      ...(poolTeam(row.teamId, key) ? { viaPool: true as const } : {})
    })
  }

  // A team listed in a division needs no second row without one: its games
  // outside any division are still its games.
  const divisioned = new Set(
    [...byKey.values()]
      .filter(team => team.divisionId != null)
      .map(team => team.teamId)
  )
  for (const team of divisioned) byKey.delete(`${team} `)

  // Newest division first, and a team with no division at the end: a page opens on
  // what somebody is doing now, not on what they did three years ago.
  return [...byKey.values()].sort((a, b) => {
    const byYear = (b.divisionYear ?? 0) - (a.divisionYear ?? 0)
    if (byYear !== 0) return byYear
    return a.teamName.localeCompare(b.teamName)
  })
}

function pathParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}

function userIdParam(value: string | string[] | undefined): string {
  try {
    return asUserId(pathParam(value))
  } catch {
    throw badRequest('Expected a canonical user id')
  }
}

/** An existing-player add as an idempotency claim keeps it. */
function existingResultId(result: ExistingAdd): string {
  if (result.kind === 'pending')
    return `pending ${result.userId} ${result.requestId}`
  if (result.kind === 'unchanged') return `unchanged ${result.userId}`
  return `added ${result.userId} ${result.requestId ?? ''} ${result.told ?? ''}`
}

function existingResultOf(held: string): ExistingAdd {
  const [kind, userId, requestId, told] = held.split(' ')
  if (kind === 'pending') return { kind, userId, requestId }
  if (kind === 'unchanged') return { kind, userId }
  return {
    kind: 'added',
    userId,
    requestId: requestId === '' ? null : requestId,
    told: told === undefined || told === '' ? null : (told as PlayerAddTold)
  }
}

/** A video row as placement reads it. */
function placementVideoOf(video: {
  id: string
  startAt: Date | string | null
  syncOffsetSec: number
  durationSec: number | null
}): PlacementVideo & { startAt: Date | null } {
  return {
    id: video.id,
    startAt: video.startAt == null ? null : new Date(video.startAt),
    syncOffsetSec: video.syncOffsetSec,
    durationSec: video.durationSec
  }
}
