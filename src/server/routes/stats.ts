import { Router } from 'express'
import { type Kysely, sql, type SqlBool } from 'kysely'

import { divisionStandings } from '../../common/divisionStandings'
import { badRequest, notFound, unauthorized } from '../../common/errors'
import { compareNames } from '../../common/nameOrder'
import { inningsPitched } from '../../common/statExtras'
import { asUserId } from '../../common/userId'
import {
  crossDivisionScope,
  guardsPerson,
  openablePeople,
  type VisibleScopes,
  visibleScopes
} from '../access'
import { onePerson } from '../admin/people'
import type { Database } from '../db/database'
import {
  isWithdrawnKey,
  publicUserId,
  withdrawnGames
} from '../games/withdrawn'
import { publicNames } from '../groups/playerNamePrivacy'
import { imageUrl } from '../media/imageUrls'
import type { MediaContext } from '../media/mediaContext'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import {
  countedDivision,
  elsewhereDivisions,
  listedInDivision,
  statDivisionJoin,
  statDivisionOn
} from '../seasons/crossDivision'
import {
  advancedTotals,
  battingLines,
  battingRates,
  mbaCounts,
  opponentSplits,
  opponentSplitsByUser,
  pitchingLines,
  pitchingRates,
  withAdvancedBatting,
  withAdvancedPitching,
  withGameRules
} from '../stats'
import { divisionParticipants, divisionResults } from '../stats/divisionTeams'
import { playerSplits } from '../stats/playerSplits'
import {
  gameStatRules,
  playerFilterOf,
  statRows,
  type StatRowWithGame
} from '../stats/rows'
import { readerOf } from '../users/readerNames'

/** Whether figures count exhibition games, as every route here asks it. */
function exhibitionsAsked(query: Record<string, unknown>): boolean {
  const asked = query.includeExhibitions
  if (asked !== undefined && asked !== 'true' && asked !== 'false')
    throw badRequest('includeExhibitions must be true or false')
  return asked !== 'false'
}

/**
 * A player's stats by division and for their career, a division's standings, and
 * the plays behind any of it.
 *
 * A figure can be opened: `/players/:userId/plays` returns the plays a number
 * was worked out from, so a total is never something a viewer has to take on
 * trust. The plays route takes no team, so a figure read with both a team and
 * a division (that team's lines from games filed in the division, the box
 * score's Player link) is the one it does not reproduce.
 */
export function statsRoutes(
  db: Kysely<Database>,
  media?: MediaContext
): Router {
  const router = Router()

  /**
   * One player's figures, for whichever games the reader is asking about.
   *
   * Filtered on the way in rather than on the way out: a division, a team or a
   * year narrows the rows this is a sum of, and the same request comes back with
   * the divisions, teams and years there are to choose from — which is what the
   * filter on the page offers. A career is the unfiltered answer.
   *
   * Every figure is a sum of `game_player_stats`, so a total here and a line in
   * a box score are the same rows added up differently.
   */
  router.get(
    '/players/:userId/stats',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const userId = userIdParam(req.params.userId)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)

      const { divisionId, teamId, year, opponentDivisionId } = playerFilterOf(
        req.query
      )
      const includeExhibitions = exhibitionsAsked(req.query)

      // Every row that is this person, not every row under this id: one child
      // on five teams is five ids, and four of them are closed into the fifth.
      const person = await onePerson(db, userId)

      // Everything they have, so the filter can be offered; the figures
      // themselves are then taken from whichever of those rows were asked for.
      //
      // The rows come back under whichever id was current when each game was
      // written, and a total grouped by that id would be one line per team
      // again. They are one person here, so they carry one id.
      const advanced = req.query.advanced === 'true'
      const read = (
        await statRows(db, {
          userIds: person.userIds,
          includeExhibitions,
          advanced: advanced ? 'both' : undefined
        })
      ).map(row => ({
        ...row,
        userId: person.userId
      }))
      // Each game's locked rules, read once: whether it is softball, and the
      // columns.
      const rules = await gameStatRules(
        db,
        read.map(row => row.gameId)
      )
      const all = withGameRules(read, rules.byGame)

      // A player's own figures are always theirs to see, and their
      // guardian's, from every team they have played for; anyone else's are
      // visible only for the teams the reader can already see, or a division
      // the game counts in.
      const ownFigures =
        person.userIds.includes(actor.userId) ||
        (await guardsPerson(db, scopes, actor.userId, person))
      const visible =
        ownFigures || scopes.isAdmin
          ? all
          : all.filter(row => canSeeLine(scopes, row))
      if (visible.length === 0 && all.length > 0 && !ownFigures) {
        throw notFound()
      }

      // A line is in the division it counts in. Asked with a team as well,
      // that team's lines from games filed in the division are in it too, as
      // the box score asks for its game's division and the side's team.
      const chosen = visible.filter(
        row =>
          (divisionId == null ||
            row.divisionId === divisionId ||
            (teamId != null && row.gameDivisionId === divisionId)) &&
          (teamId == null || row.teamId === teamId) &&
          (year == null || yearOf(row.startAt) === year) &&
          (opponentDivisionId == null ||
            row.opponentDivisionId === opponentDivisionId)
      )
      const statFlags = rules.flagsOf(chosen.map(row => row.gameId))
      const byOpponentDivision = opponentSplits(chosen)

      const [batting] = battingLines(chosen)
      const [pitching] = pitchingLines(chosen)
      const totals = advanced ? advancedTotals(chosen) : undefined
      // The rows the totals are the sum of: a team each for a career, a game
      // each once the page is narrowed to a division, a team or a year.
      const splits = await playerSplits(
        db,
        chosen,
        divisionId == null && teamId == null && year == null ? 'team' : 'game',
        statFlags,
        advanced
      )

      const divisions = new Map<string, { name: string; year: number | null }>()
      const teams = new Map<string, string>()
      const years = new Set<number>()
      for (const row of visible) {
        if (row.divisionId != null) {
          divisions.set(row.divisionId, {
            name: row.divisionName ?? 'Division',
            year: row.divisionYear
          })
        }
        if (row.teamId != null) teams.set(row.teamId, row.teamName ?? 'Team')
        const played = yearOf(row.startAt)
        if (played != null) years.add(played)
      }

      res.json({
        // The open row, so a page opened on a closed id says who it really is.
        userId: person.userId,
        filter: {
          divisionId: divisionId ?? null,
          teamId: teamId ?? null,
          year: year ?? null
        },
        games: new Set(chosen.map(row => row.gameId)).size,
        batting:
          batting == null
            ? null
            : {
                ...batting,
                rates: battingRates(
                  batting,
                  statFlags,
                  mbaCounts(chosen).get(batting.userId)
                ),
                ...withAdvancedBatting(batting, totals)
              },
        pitching:
          pitching == null
            ? null
            : {
                ...pitching,
                ip: inningsPitched(pitching.outs),
                rates: pitchingRates(pitching),
                ...withAdvancedPitching(pitching, totals)
              },
        // Newest division first, then teams by name: a list whose order is
        // whatever Postgres returned reshuffles itself between two readings of
        // the same page.
        options: {
          divisions: [...divisions]
            .map(([id, division]) => ({
              divisionId: id,
              name: division.name,
              year: division.year
            }))
            .sort((a, b) => {
              const byYear = (b.year ?? 0) - (a.year ?? 0)
              return byYear === 0 ? compareNames(a.name, b.name) : byYear
            }),
          teams: [...teams]
            .map(([id, name]) => ({ teamId: id, name }))
            .sort((a, b) => a.name.localeCompare(b.name)),
          years: [...years].sort((a, b) => b - a)
        },
        // The columns the games call for, and the split by the opponent's
        // division class, before the splits so a short read keeps them.
        statFlags,
        ...(byOpponentDivision == null ? {} : { byOpponentDivision }),
        // Last, after everything the page cannot do without: a reader that
        // cuts a long answer short, as Tess's does, loses rows from the end of
        // this, the pitching before the batting's oldest, and keeps the totals
        // and the filter.
        splits
      })
    })
  )

  router.get(
    '/divisions/:divisionId/standings',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const divisionId = pathParam(req.params.divisionId)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)

      const teams = await db
        .selectFrom('division_teams')
        .select(['team_id'])
        .where('division_id', '=', divisionId)
        .where('active', '=', true)
        .execute()
      const division = await db
        .selectFrom('divisions')
        .select('id')
        .where('id', '=', divisionId)
        .executeTakeFirst()
      if (division == null) throw notFound()

      // A division's table is visible to anyone in it, or to anyone the division
      // or its league has opened itself up to, and to anybody else signed in
      // once a team plays in it: every team's page is open to them in the
      // non-member view, and shows where the team stands. A division with no
      // team in it has no team page to show it on.
      if (
        teams.length === 0 &&
        !scopes.divisionIds.has(divisionId) &&
        !scopes.isAdmin
      )
        throw notFound()

      const includeExhibitions = exhibitionsAsked(req.query)
      const { teams: participants } = await divisionParticipants(db, divisionId)
      res.json(
        divisionStandings(
          participants.filter(
            team =>
              includeExhibitions ||
              team.activeMember ||
              team.parentMember ||
              team.playsInDivision
          ),
          await divisionResults(db, divisionId),
          includeExhibitions
        ).map(({ logoPath, ...row }) => ({
          ...row,
          logoUrl: media == null ? null : imageUrl(media.space, logoPath)
        }))
      )
    })
  )

  router.get(
    '/divisions/:divisionId/stats',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const divisionId = pathParam(req.params.divisionId)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      if (!scopes.isAdmin && !scopes.divisionIds.has(divisionId))
        throw notFound()
      const division = await db
        .selectFrom('divisions')
        .select('id')
        .where('id', '=', divisionId)
        .executeTakeFirst()
      if (division == null) throw notFound()
      const read = await statRows(db, {
        divisionId,
        visibleGames: scopes,
        includeExhibitions: exhibitionsAsked(req.query)
      })
      const rules = await gameStatRules(
        db,
        read.map(row => row.gameId)
      )
      const rows = withGameRules(read, rules.byGame)
      const mba = mbaCounts(rows)
      const split = opponentSplitsByUser(rows)
      const opens = await openablePeople(
        db,
        scopes,
        actor.userId,
        rows.map(row => row.userId).filter(id => !isWithdrawnKey(id))
      )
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
      res.json({
        divisionId,
        statFlags: rules.statFlags,
        batting: battingLines(rows).map(line => ({
          ...line,
          userId: publicUserId(line.userId),
          openable: opens.has(line.userId),
          shortName: names.get(line.userId) ?? 'Unknown',
          rates: battingRates(line, rules.statFlags, mba.get(line.userId)),
          ...(split.has(line.userId)
            ? { byOpponentDivision: split.get(line.userId) }
            : {})
        })),
        pitching: pitchingLines(rows).map(line => ({
          ...line,
          userId: publicUserId(line.userId),
          openable: opens.has(line.userId),
          shortName: names.get(line.userId) ?? 'Unknown',
          ip: inningsPitched(line.outs),
          rates: pitchingRates(line)
        }))
      })
    })
  )

  router.get(
    '/players/:userId/plays',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const userId = userIdParam(req.params.userId)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)

      // Every row that is this person: a merge closes a row without moving
      // the plays written under it.
      const person = await onePerson(db, userId)
      // Their own plays, and their guardian's child's, from every team.
      const ownPlays =
        person.userIds.includes(actor.userId) ||
        (await guardsPerson(db, scopes, actor.userId, person))
      // Games their part in was withdrawn from are not on their record.
      const withdrawn = await withdrawnGames(db, person.userIds)

      const playTeam = sql.ref('event_players.team_id')
      const playDivision = countedDivision('play_member', playTeam)
      const asked = req.query.divisionId
      // Their plays meet only the teams the plays name.
      const elsewhere = await elsewhereDivisions(db, {
        divisionId: typeof asked === 'string' && asked !== '' ? asked : null,
        teamsOf: sql`select distinct person_play.team_id from event_players person_play
          join gumbo_ids person_gumbo on person_gumbo.gumbo_id = person_play.gumbo_id
         where person_gumbo.user_id = any(${person.userIds}::text[])
           and person_play.team_id is not null`
      })
      let query = db
        .selectFrom('event_players')
        .innerJoin('gumbo_ids', 'gumbo_ids.gumbo_id', 'event_players.gumbo_id')
        .innerJoin('events', 'events.id', 'event_players.event_id')
        .innerJoin('games', 'games.id', 'events.gameId')
        // The division the play counts in, as its team's line does, worked
        // out once for the read.
        .leftJoin(statDivisionJoin(elsewhere, 'play_member'), join =>
          join.on(statDivisionOn('play_member', playTeam))
        )
        .select([
          'events.id as eventId',
          'events.gameId as gameId',
          'events.atBatIndex as atBatIndex',
          'events.inning as inning',
          'events.halfInning as halfInning',
          'events.eventType as eventType',
          'events.rbi as rbi',
          'events.startTime as startTime',
          // The division the play counts in, and those its game counts in,
          // which decide who may see it.
          playDivision.as('divisionId'),
          'games.division_id as gameDivisionId',
          crossDivisionScope.as('crossDivisionId'),
          'games.start_at as gameStartAt',
          'event_players.team_id as teamId',
          'event_players.role as role'
        ])
        .where('gumbo_ids.user_id', 'in', person.userIds)
        .where('events.hidden', '=', false)
        .$if(withdrawn.length > 0, query =>
          query.where('events.gameId', 'not in', withdrawn)
        )

      const divisionId = req.query.divisionId
      if (typeof divisionId === 'string' && divisionId !== '') {
        query = query
          .where(await listedInDivision(db, divisionId))
          .where(sql<SqlBool>`${playDivision} = ${divisionId}`)
      }
      const eventType = req.query.eventType
      if (typeof eventType === 'string' && eventType !== '') {
        query = query.where('events.eventType', '=', eventType)
      }

      // Opening a batting figure should show the plays that figure came from,
      // not every play the player was anywhere near, so the role can be
      // narrowed. Anything unrecognised is ignored rather than rejected.
      const role = req.query.role
      if (typeof role === 'string' && isPlayerRole(role)) {
        query = query.where('event_players.role', '=', role)
      }

      const rows = await query
        .orderBy('games.start_at', 'desc')
        .orderBy(sql`games.id collate "C"`)
        .orderBy('events.atBatIndex')
        .orderBy(sql`events.id collate "C"`)
        .orderBy(sql`event_players.role collate "C"`)
        .execute()

      // The same rule as everywhere else, applied row by row: a play is
      // visible if its game is.
      const visible = rows.filter(
        row => scopes.isAdmin || ownPlays || canSeeLine(scopes, row)
      )

      res.json(
        visible.map(row => ({
          eventId: row.eventId,
          gameId: row.gameId,
          atBatIndex: row.atBatIndex,
          inning: row.inning,
          halfInning: row.halfInning,
          eventType: row.eventType,
          rbi: row.rbi,
          role: row.role,
          divisionId: row.divisionId,
          startTime:
            row.startTime == null ? null : new Date(row.startTime).toISOString()
        }))
      )
    })
  )

  return router
}

/**
 * Whether a reader sees somebody else's line or play: through its team, or
 * through a division its game counts in.
 */
function canSeeLine(
  scopes: VisibleScopes,
  row: Pick<StatRowWithGame, 'gameDivisionId' | 'crossDivisionId'> & {
    teamId: string | null
  }
): boolean {
  return (
    (row.teamId != null && scopes.teamIds.has(row.teamId)) ||
    [row.gameDivisionId, row.crossDivisionId].some(
      id => id != null && scopes.divisionIds.has(id)
    )
  )
}

/** The calendar year a game was played in, for the year filter. */
function yearOf(startAt: Date | string | null): number | null {
  if (startAt == null) return null
  const when = startAt instanceof Date ? startAt : new Date(startAt)
  return Number.isNaN(when.getTime()) ? null : when.getUTCFullYear()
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

/** The roles a play can tag somebody in, as the schema's check constraint has them. */
const PLAYER_ROLES = [
  'batter',
  'pitcher',
  'runner',
  'scorer',
  'fielder',
  'catcher'
] as const

type PlayerRole = (typeof PLAYER_ROLES)[number]

function isPlayerRole(value: string): value is PlayerRole {
  return (PLAYER_ROLES as readonly string[]).includes(value)
}
