import { type Kysely, sql } from 'kysely'

import { DEFAULT_EVENT_DURATION_MS } from '../../common/eventTime'
import type { GameRequestTerms } from '../../common/gameApprovals'
import { gameCalendarDay } from '../../common/gameTime'
import type { Database } from '../db/database'
import type { Clock } from '../groups/requests'

/**
 * One thing holding a field or a team for a while: a game, or a proposal
 * still waiting for consent.
 */
export interface Booking {
  /** Published or proposed interval retained only for the manager while another move is pending. */
  managerOnly?: boolean
  /**
   * The game it is or will be: a game row's id, or the id a pending
   * proposal reserves for its game. It stays the same once the proposal is
   * accepted.
   */
  key: string
  /** Whether it is a proposal still waiting for consent. */
  pending: boolean
  fieldId: string | null
  size: string | null
  homeTeamId: string
  awayTeamId: string
  divisionId: string | null
  /** The other division of a game between two, whichever it is filed in. */
  crossDivisionId?: string
  /**
   * The league whose booking it is: its division's league, or with none the
   * league both its teams belong to. Absent, it belongs to no league and
   * holds the field for everyone.
   */
  leagueId?: string
  start: number
  end: number
}

/** Where to look: some fields, some teams, or both. */
export interface OccupancyQuery {
  /** Practice placement reserves both the current and every proposed interval until consent. */
  includePendingMoves?: boolean
  /** Pending changes still leave these teams committed to the published game. */
  keepScheduledFor?: string[]
  fieldIds?: string[]
  teamIds?: string[]
  /** Leave out bookings that end before this instant. */
  from?: Date
}

/**
 * A booking's league from its division's league and its two teams' leagues,
 * read beside it: the division's, else the one league both teams are in.
 */
function bookingLeague(
  division: string | null,
  home: string | null,
  away: string | null
): { leagueId?: string } {
  const league = division ?? (home != null && home === away ? home : null)
  return league == null ? {} : { leagueId: league }
}

function endOf(start: Date, end: Date | null): number {
  return end == null
    ? start.getTime() + DEFAULT_EVENT_DURATION_MS
    : end.getTime()
}

/**
 * Every booking on the fields, or of the teams, asked for: game rows that
 * are not cancelled, and pending, unexpired game proposals. A pending
 * change to a game stands in for that game's row, unless it cancels the
 * game, which holds its place until the cancellation is accepted.
 */
export async function occupancy(
  db: Kysely<Database>,
  query: OccupancyQuery,
  clock: Clock
): Promise<Booking[]> {
  const fieldIds = query.fieldIds ?? []
  const teamIds = query.teamIds ?? []
  if (fieldIds.length === 0 && teamIds.length === 0) return []
  const from = query.from?.getTime() ?? Number.NEGATIVE_INFINITY
  // Only the bookings that end at `from` or later; a game with no end runs
  // the default length.
  const rows = await db
    .selectFrom('games')
    .leftJoin('divisions', 'divisions.id', 'games.division_id')
    .leftJoin('teams as home', 'home.id', 'games.home_team_id')
    .leftJoin('teams as away', 'away.id', 'games.away_team_id')
    .select([
      'games.id',
      'games.field_id',
      'games.field_size',
      'games.home_team_id',
      'games.away_team_id',
      'games.division_id',
      'games.cross_division_id',
      'games.start_at',
      'games.end_at',
      'divisions.league_id as division_league',
      'home.league_id as home_league',
      'away.league_id as away_league'
    ])
    .where('games.status', '!=', 'cancelled')
    .where(eb =>
      eb.or([
        ...(fieldIds.length === 0
          ? []
          : [eb('games.field_id', 'in', fieldIds)]),
        ...(teamIds.length === 0
          ? []
          : [
              eb('games.home_team_id', 'in', teamIds),
              eb('games.away_team_id', 'in', teamIds)
            ])
      ])
    )
    .$if(query.from != null, qb =>
      qb.where(eb =>
        eb.or([
          eb('games.end_at', '>=', query.from!),
          eb.and([
            eb('games.end_at', 'is', null),
            eb(
              'games.start_at',
              '>=',
              new Date(from - DEFAULT_EVENT_DURATION_MS)
            )
          ])
        ])
      )
    )
    .execute()
  const bookings = new Map<string, Booking>()
  for (const row of rows) {
    const end = endOf(row.start_at, row.end_at)
    bookings.set(row.id, {
      key: row.id,
      pending: false,
      fieldId: row.field_id,
      size: row.field_size,
      homeTeamId: row.home_team_id,
      awayTeamId: row.away_team_id,
      divisionId: row.division_id,
      ...(row.cross_division_id != null && {
        crossDivisionId: row.cross_division_id
      }),
      ...bookingLeague(row.division_league, row.home_league, row.away_league),
      start: row.start_at.getTime(),
      end
    })
  }
  // The proposals on the fields or of the teams, and the changes to a game
  // found above, which may move it away.
  const gameIds = [...bookings.keys()]
  const keepTeams = new Set(query.keepScheduledFor)
  const commitments = [...bookings.values()].filter(
    booking =>
      query.includePendingMoves === true ||
      keepTeams.has(booking.homeTeamId) ||
      keepTeams.has(booking.awayTeamId)
  )
  // A proposal's league comes from the division and teams its terms name.
  const requests = await db
    .selectFrom('group_requests')
    .leftJoin('divisions', join =>
      join.on(
        sql<boolean>`divisions.id = group_requests.terms->'game'->>'divisionId'`
      )
    )
    .leftJoin('teams as home', join =>
      join.on(
        sql<boolean>`home.id = group_requests.terms->'game'->>'homeTeamId'`
      )
    )
    .leftJoin('teams as away', join =>
      join.on(
        sql<boolean>`away.id = group_requests.terms->'game'->>'awayTeamId'`
      )
    )
    .select([
      'group_requests.terms',
      'divisions.league_id as division_league',
      'home.league_id as home_league',
      'away.league_id as away_league'
    ])
    .where('group_requests.kind', '=', 'game')
    .where('group_requests.status', '=', 'pending')
    .where('group_requests.expires_at', '>', clock.now())
    .where(eb =>
      eb.or([
        ...(fieldIds.length === 0
          ? []
          : [
              eb(
                sql<string>`group_requests.terms->'game'->>'fieldId'`,
                'in',
                fieldIds
              )
            ]),
        ...(teamIds.length === 0
          ? []
          : [
              eb(
                sql<string>`group_requests.terms->'game'->>'homeTeamId'`,
                'in',
                teamIds
              ),
              eb(
                sql<string>`group_requests.terms->'game'->>'awayTeamId'`,
                'in',
                teamIds
              )
            ]),
        ...(gameIds.length === 0
          ? []
          : [eb(sql<string>`group_requests.terms->>'gameId'`, 'in', gameIds)])
      ])
    )
    .execute()
  for (const request of requests) {
    const terms = request.terms as GameRequestTerms
    const game = terms.game
    const key = terms.gameId ?? terms.proposedGameId
    if (key == null) continue
    if (game.status === 'cancelled') continue
    const onField = game.fieldId != null && fieldIds.includes(game.fieldId)
    const ofTeam =
      teamIds.includes(game.homeTeamId) || teamIds.includes(game.awayTeamId)
    if (!onField && !ofTeam) {
      // A change moving the game away frees what its row held here.
      if (terms.gameId != null) bookings.delete(terms.gameId)
      continue
    }
    const start = new Date(game.startAt)
    const end = endOf(start, game.endAt == null ? null : new Date(game.endAt))
    if (end < from) continue
    // A change says its own division; the game it changes has the other.
    const changed = bookings.get(key)
    const crossDivisionId =
      terms.crossDivisionId ??
      (changed?.crossDivisionId === game.divisionId
        ? changed?.divisionId
        : changed?.crossDivisionId)
    const proposal: Booking = {
      key,
      pending: true,
      fieldId: game.fieldId ?? null,
      size: game.fieldSize ?? null,
      homeTeamId: game.homeTeamId,
      awayTeamId: game.awayTeamId,
      divisionId: game.divisionId,
      ...(crossDivisionId != null && { crossDivisionId }),
      ...bookingLeague(
        request.division_league,
        request.home_league,
        request.away_league
      ),
      start: start.getTime(),
      end
    }
    bookings.set(key, proposal)
    if (
      query.includePendingMoves === true ||
      keepTeams.has(game.homeTeamId) ||
      keepTeams.has(game.awayTeamId)
    )
      commitments.push(proposal)
  }
  // All intervals refer to the same underlying game. Callers replacing
  // that game must be able to leave out its pending change as well.
  const retained = commitments.filter(
    booking => bookings.get(booking.key) !== booking
  )
  return [
    ...bookings.values(),
    ...(query.includePendingMoves === true
      ? retained
      : retained.map(booking => ({ ...booking, managerOnly: true })))
  ].sort((a, b) => a.start - b.start)
}

/**
 * Whether two bookings of one field run into each other: they overlap, or
 * are closer than the field's size switch time when their sizes differ.
 */
export function collides(
  a: Pick<Booking, 'start' | 'end' | 'size'>,
  b: Pick<Booking, 'start' | 'end' | 'size'>,
  switchMs: number
): boolean {
  const gap =
    a.size != null && b.size != null && a.size !== b.size ? switchMs : 0
  return a.start < b.end + gap && b.start < a.end + gap
}

/**
 * Team calendar entries hold their team, and practices also hold their field
 * and local day. A practice's holds name its division, and its field hold its
 * team and its team hold its field, so a practice build can tell its own
 * division's practices from what closes the field or the coach's time.
 */
export interface EventHolds {
  fieldHolds: Array<{
    key: string
    fieldId: string
    start: number
    end: number
    practice: boolean
    divisionId?: string
    teamId?: string
    /** Its division's league, else its team's. */
    leagueId?: string
  }>
  teamHolds: Array<{
    key: string
    teamId: string
    start: number
    end: number
    fieldId?: string
    divisionId?: string
  }>
  practiceDays: Array<{
    teamId: string
    divisionId?: string
    divisionTimezone?: string
    start: number
    date: string
    timezone: string
  }>
}

export const EVENT_HOLD_MINUTES = 60

/**
 * What the calendars' entries hold of these fields and teams, passing over
 * those in `leaveOut`: the practices a build takes off when it is published.
 */
export async function teamEventHolds(
  db: Kysely<Database>,
  query: Pick<OccupancyQuery, 'from' | 'teamIds' | 'fieldIds'> & {
    leaveOut?: readonly string[]
  }
): Promise<EventHolds> {
  const teamIds = query.teamIds ?? []
  const fieldIds = query.fieldIds ?? []
  const holds: EventHolds = { fieldHolds: [], teamHolds: [], practiceDays: [] }
  if (teamIds.length === 0 && fieldIds.length === 0) return holds
  const from = query.from
  const rows = await db
    .selectFrom('team_events')
    .leftJoin('divisions', 'divisions.id', 'team_events.division_id')
    .leftJoin('teams', 'teams.id', 'team_events.team_id')
    .select([
      'team_events.id',
      'team_events.field_id',
      'team_events.team_id',
      'team_events.event_type',
      'team_events.division_id',
      'team_events.start_at',
      'team_events.end_at',
      'team_events.timezone',
      'divisions.timezone as division_timezone',
      'divisions.league_id as division_league',
      'teams.league_id as team_league'
    ])
    .where('team_events.status', '=', 'scheduled')
    .where(eb =>
      eb.or([
        ...(teamIds.length === 0
          ? []
          : [eb('team_events.team_id', 'in', teamIds)]),
        ...(fieldIds.length === 0
          ? []
          : [
              eb.and([
                eb('team_events.event_type', '=', 'practice'),
                eb('team_events.field_id', 'in', fieldIds)
              ])
            ])
      ])
    )
    .$if(from !== undefined, qb =>
      qb.where(eb =>
        eb.or([
          eb('team_events.end_at', '>=', from!),
          eb.and([
            eb('team_events.end_at', 'is', null),
            eb(
              'team_events.start_at',
              '>=',
              new Date(from!.getTime() - EVENT_HOLD_MINUTES * 60_000)
            )
          ])
        ])
      )
    )
    .orderBy('team_events.start_at')
    .orderBy('team_events.id')
    .execute()
  const left = new Set(query.leaveOut)
  const asked = { teams: new Set(teamIds), fields: new Set(fieldIds) }
  for (const row of rows) {
    if (left.has(row.id)) continue
    const start = row.start_at.getTime()
    const end = row.end_at?.getTime() ?? start + EVENT_HOLD_MINUTES * 60_000
    const practice = row.event_type === 'practice'
    if (asked.teams.has(row.team_id)) {
      holds.teamHolds.push({
        key: row.id,
        teamId: row.team_id,
        start,
        end,
        ...(practice && row.field_id != null && { fieldId: row.field_id }),
        ...(practice &&
          row.division_id != null && { divisionId: row.division_id })
      })
      if (practice)
        holds.practiceDays.push({
          teamId: row.team_id,
          ...(row.division_id != null && { divisionId: row.division_id }),
          ...(row.division_timezone != null && {
            divisionTimezone: row.division_timezone
          }),
          start,
          date: gameCalendarDay(row.start_at.toISOString(), row.timezone),
          timezone: row.timezone
        })
    }
    if (practice && row.field_id !== null && asked.fields.has(row.field_id))
      holds.fieldHolds.push({
        key: row.id,
        fieldId: row.field_id,
        start,
        end,
        practice: true,
        ...(row.division_id != null && { divisionId: row.division_id }),
        teamId: row.team_id,
        ...((row.division_league ?? row.team_league) != null && {
          leagueId: (row.division_league ?? row.team_league)!
        })
      })
  }
  return holds
}
