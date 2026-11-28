import type { Kysely } from 'kysely'

import type { UmpireSchedulePage } from '../../common/api'
import { badRequest, forbidden, notFound } from '../../common/errors'
import { calendarDateText } from '../../common/groupCreation'
import { initialUmpireGame } from '../../common/nextGame'
import { OPEN_SIDE_NAME, wireSideId } from '../../common/openSides'
import { umpirePositions } from '../../common/umpires'
import {
  umpireColumns,
  type UmpireGameRow,
  type UmpireLeague,
  type UmpireSchedule
} from '../../common/umpireSchedule'
import {
  DEFAULT_UMPIRE_SORT,
  parseUmpireSort,
  sameUmpireSort,
  storedUmpireSort,
  umpireRowOrder,
  umpireSortError,
  type UmpireSortKey,
  type UmpireSortRow,
  umpireSortText
} from '../../common/umpireSort'
import {
  hardUmpireConflict,
  localDate,
  softUmpireConflict,
  umpireCloseness,
  umpireDate,
  umpireEnd,
  umpireFilterError,
  type UmpireFilters,
  umpireTimeMatches
} from '../../common/umpireTime'
import { type OnePerson, onePerson } from '../admin/people'
import type { Actor } from '../auth/sessions'
import { now } from '../clock'
import type { Database } from '../db/database'
import type { UmpirePageQuery } from '../events/eventListQuery'
import { canAdminister, requireGroupAdmin } from '../groups/rights'
import { imageUrl } from '../media/imageUrls'
import type { MediaContext } from '../media/mediaContext'
import { inListOrder } from '../schedule/scheduleCursor'
import type { Reader } from '../users/readerNames'
import { levels } from './admin'
import { umpireAffiliations } from './affiliations'
import {
  readerUmpireNames,
  umpireFamily,
  type UmpireIdentity,
  umpireIdentity,
  umpireInterval,
  umpireIsPlaying
} from './context'
import { noteTypes } from './notes'
import { umpirePageAround, umpirePageOfHeld } from './scheduleOrder'
import { types } from './types'

export async function umpireLeagues(
  db: Kysely<Database>,
  actor: Actor,
  media?: MediaContext
): Promise<UmpireLeague[]> {
  const person = await onePerson(db, actor.userId)
  const rows = await db
    .selectFrom('leagues')
    .innerJoin('league_umpires as u', 'u.league_id', 'leagues.id')
    .select(['leagues.id', 'leagues.name', 'leagues.logo_path'])
    .where('u.user_id', 'in', person.userIds)
    .where('umpire_management', '=', true)
    .distinct()
    .orderBy('leagues.name')
    .execute()
  return rows.map(l => ({
    id: l.id,
    name: l.name,
    logoUrl: media == null ? null : imageUrl(media.space, l.logo_path)
  }))
}
export async function umpireAccess(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  view: string
): Promise<boolean> {
  const league = await db
    .selectFrom('leagues')
    .select('umpire_management')
    .where('id', '=', leagueId)
    .executeTakeFirst()
  if (league == null) throw notFound('No league')
  if (!league.umpire_management) throw forbidden('Umpire management is off')
  if (view === 'league') {
    await requireGroupAdmin(db, actor, { kind: 'league', id: leagueId })
    return true
  }
  if (
    view === 'schedule' &&
    (await canAdminister(db, actor, { kind: 'league', id: leagueId }))
  )
    return true
  if (view !== 'umpire' && view !== 'schedule')
    throw badRequest('Choose umpire, league or schedule view')
  if ((await leagueUmpire(db, leagueId, actor.userId)) == null)
    throw forbidden('Not an umpire for this league')
  return await canAdminister(db, actor, { kind: 'league', id: leagueId })
}
/**
 * The person `userId` is, through every merged account, when one of those
 * accounts holds the league's umpire role; null when none does. The one
 * role check `umpireAccess` and the availability reads share.
 */
export async function leagueUmpire(
  db: Kysely<Database>,
  leagueId: string,
  userId: string
): Promise<OnePerson | null> {
  const person = await onePerson(db, userId)
  const role = await db
    .selectFrom('league_umpires')
    .select('user_id')
    .where('league_id', '=', leagueId)
    .where('user_id', 'in', person.userIds)
    .executeTakeFirst()
  return role == null ? null : person
}
/**
 * Whether the viewer (`family[0]`, through any of its merged accounts) is
 * accepted into the league at any level, which puts every one of the league's
 * games in their umpire schedule: they administer it (`leagueAdmin`), are a
 * member of it or of one of its divisions, hold any role on it, on one of its
 * divisions or on a team active in one of its divisions, belong in any role to
 * such a team, or anyone in the family plays on one (a guardian's child). A
 * team whose `division_teams` row is inactive counts for none of these, and a
 * follower is never accepted.
 */
export async function umpireAcceptance(
  db: Kysely<Database>,
  leagueId: string,
  family: UmpireIdentity[],
  leagueAdmin: boolean
): Promise<boolean> {
  if (leagueAdmin) return true
  const viewer = family[0].userIds
  // A disabled child gives their guardian nothing, as they give no choice.
  const players = [
    ...new Set(
      family.filter((p, i) => i === 0 || p.active).flatMap(p => p.teamIds)
    )
  ]
  const { accepted } = await db
    .selectNoFrom(eb => {
      const activeTeams = eb
        .selectFrom('division_teams as st')
        .innerJoin('divisions as s', 's.id', 'st.division_id')
        .select('st.team_id')
        .where('s.league_id', '=', leagueId)
        .where('st.active', '=', true)
      return eb
        .or([
          eb.exists(
            eb
              .selectFrom('league_members')
              .select('id')
              .where('league_id', '=', leagueId)
              .where('user_id', 'in', viewer)
          ),
          eb.exists(
            eb
              .selectFrom('division_members as m')
              .innerJoin('divisions as s', 's.id', 'm.division_id')
              .select('m.id')
              .where('s.league_id', '=', leagueId)
              .where('m.user_id', 'in', viewer)
          ),
          eb.exists(
            eb
              .selectFrom('scope_roles as r')
              .select('r.id')
              .where('r.user_id', 'in', viewer)
              .where(rb =>
                rb.or([
                  rb.and([
                    rb('r.scope_type', '=', 'league'),
                    rb('r.scope_id', '=', leagueId)
                  ]),
                  rb.and([
                    rb('r.scope_type', '=', 'division'),
                    rb(
                      'r.scope_id',
                      'in',
                      rb
                        .selectFrom('divisions')
                        .select('id')
                        .where('league_id', '=', leagueId)
                    )
                  ]),
                  rb.and([
                    rb('r.scope_type', '=', 'team'),
                    rb('r.scope_id', 'in', activeTeams)
                  ])
                ])
              )
          ),
          eb.exists(
            eb
              .selectFrom('memberships')
              .select('id')
              .where('user_id', 'in', viewer)
              .where('team_id', 'in', activeTeams)
          ),
          ...(players.length === 0
            ? []
            : [eb.exists(activeTeams.where('st.team_id', 'in', players))])
        ])
        .as('accepted')
    })
    .executeTakeFirstOrThrow()
  return accepted === true
}
/**
 * The league's umpire schedule as `actor` sees it, its rows in `sort`, else
 * the league's default sort, else Date 1→9 then Division A→Z. The people it
 * names are short, except those a `reader` (passed by a read alone) may read
 * in full.
 */
export async function schedule(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  view: 'umpire' | 'league' | 'schedule',
  filters: UmpireFilters,
  reader?: Reader,
  sort?: UmpireSortKey[]
): Promise<UmpireSchedule> {
  return (
    await sortedSchedule(db, actor, leagueId, view, filters, reader, sort)
  ).schedule
}
/** `schedule`, with each row's sort keys, which its pages are cut by. */
async function sortedSchedule(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  view: 'umpire' | 'league' | 'schedule',
  filters: UmpireFilters,
  reader: Reader | undefined,
  sort: UmpireSortKey[] | undefined
): Promise<{ schedule: UmpireSchedule; keys: Map<string, UmpireSortRow> }> {
  const isAdmin = await umpireAccess(db, actor, leagueId, view)
  if (filters.priorDivisions != null && view !== 'schedule')
    throw badRequest('priorDivisions requires schedule view')
  if (filters.priorDivisions === true && !isAdmin)
    throw forbidden('Only league administrators can include prior divisions')
  const error = umpireFilterError(filters)
  if (error != null) throw badRequest(error)
  const family = await umpireFamily(db, actor.userId)
  // Acceptance is league-wide: every game of the league, past or upcoming,
  // is in the accepted viewer's window, and none is in anyone else's.
  const inWindow = await umpireAcceptance(db, leagueId, family, isAdmin)
  // A viewer the window keeps from every game reads none of them.
  const seesNone =
    !inWindow && (view === 'umpire' || (view === 'schedule' && !isAdmin))
  const catalog = await types(db, leagueId)
  const notesCatalog = await noteTypes(db, leagueId)
  const notes = await db
    .selectFrom('game_umpire_notes as n')
    .innerJoin('umpire_note_types as t', 't.id', 'n.note_type_id')
    .select(['n.game_id', 'n.note_type_id', 'n.value'])
    .where('t.league_id', '=', leagueId)
    .execute()
  const counts = await db
    .selectFrom('division_umpire_type_requirements')
    .selectAll()
    .execute()
  const divisions = await db
    .selectFrom('divisions')
    .innerJoin(
      'division_umpire_requirements as r',
      'r.division_id',
      'divisions.id'
    )
    .innerJoin('umpire_levels as l', 'l.id', 'r.level_id')
    .leftJoin(
      'division_umpire_priorities as p',
      'p.division_id',
      'divisions.id'
    )
    .select([
      'divisions.id',
      'divisions.name',
      'divisions.starts_on',
      'divisions.ends_on',
      'divisions.timezone',
      'r.level_id',
      'l.name as level_name',
      'p.position as priority'
    ])
    .where('divisions.league_id', '=', leagueId)
    .execute()
  const league = await db
    .selectFrom('leagues')
    .select(['umpire_management', 'umpire_credits', 'umpire_sort'])
    .where('id', '=', leagueId)
    .executeTakeFirstOrThrow()
  const leagueSort = storedUmpireSort(league.umpire_sort)
  const applied = sort ?? leagueSort ?? DEFAULT_UMPIRE_SORT
  const games = seesNone
    ? []
    : await db
        .selectFrom('games')
        .selectAll()
        .where('status', '!=', 'cancelled')
        .where('withdrawn_at', 'is', null)
        .orderBy('start_at')
        .orderBy('id')
        .execute()
  const fieldIds = [
    ...new Set(
      games.flatMap(game => (game.field_id == null ? [] : [game.field_id]))
    )
  ]
  const fieldNames = new Map<string, string>()
  if (fieldIds.length > 0) {
    const fields = await db
      .selectFrom('venue_fields')
      .select(['id', 'name'])
      .where('id', 'in', fieldIds)
      .execute()
    for (const field of fields) fieldNames.set(field.id, field.name)
  }
  const assignments = seesNone
    ? []
    : await db.selectFrom('umpire_assignments').selectAll().execute()
  const byGame = new Map<string, typeof assignments>()
  const byPerson = new Map<string, Set<string>>()
  for (const assignment of assignments) {
    const held = byGame.get(assignment.game_id) ?? []
    held.push(assignment)
    byGame.set(assignment.game_id, held)
    const games = byPerson.get(assignment.user_id) ?? new Set<string>()
    games.add(assignment.game_id)
    byPerson.set(assignment.user_id, games)
  }
  const intervals = new Map(
    games.map(g => {
      const interval = umpireInterval(g)
      return [
        g.id,
        {
          interval,
          start: Date.parse(interval.startAt),
          end: umpireEnd(interval)
        }
      ]
    })
  )
  const commitments = new Map(
    family.map(p => {
      const umpiring = new Set(
        p.userIds.flatMap(id => [...(byPerson.get(id) ?? [])])
      )
      return [
        p.userId,
        games.flatMap(g => {
          const playing = umpireIsPlaying(p, g)
          return playing || umpiring.has(g.id)
            ? [{ game: g, playing, ...intervals.get(g.id)! }]
            : []
        })
      ]
    })
  )
  const dates = new Map<string, string>()
  const gameDate = (g: (typeof games)[number]): string => {
    let date = dates.get(g.id)
    if (date == null) {
      date = umpireDate(
        intervals.get(g.id)!.interval.startAt,
        filters.timezone ?? g.timezone
      )
      dates.set(g.id, date)
    }
    return date
  }
  const roles = await db
    .selectFrom('league_umpires')
    .select('user_id')
    .where('league_id', '=', leagueId)
    .execute()
  const certifications = await db
    .selectFrom('umpire_certifications')
    .selectAll()
    .execute()
  const allPeople = new Map(family.map(p => [p.userId, p]))
  const identity = async (id: string): Promise<UmpireIdentity> => {
    const held = allPeople.get(id)
    if (held != null) return held
    const p = await umpireIdentity(db, id)
    allPeople.set(id, p)
    return p
  }
  const authors = new Map<string, OnePerson>(
    family.flatMap(p => p.userIds.map(id => [id, p]))
  )
  const authorIdentity = async (id: string): Promise<OnePerson> => {
    const held = authors.get(id)
    if (held != null) return held
    const p = await onePerson(db, id)
    for (const alias of p.userIds) authors.set(alias, p)
    return p
  }
  const affiliations = await umpireAffiliations(db, leagueId)
  const rows: UmpireGameRow[] = []
  const keys = new Map<string, UmpireSortRow>()
  const instant = now()
  const current = await db
    .selectFrom('divisions')
    .innerJoin('division_teams as st', 'st.division_id', 'divisions.id')
    .innerJoin('teams', 'teams.id', 'st.team_id')
    .select([
      'divisions.ends_on',
      'divisions.timezone',
      'teams.id',
      'teams.name'
    ])
    .where('divisions.league_id', '=', leagueId)
    .execute()
  const liveTeams = current.filter(
    s =>
      calendarDateText(s.ends_on)! >=
      new Intl.DateTimeFormat('en-CA', {
        timeZone: s.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(instant)
  )
  const eligible = family.filter(
    (p, i) =>
      p.active && (i === 0 || liveTeams.some(t => p.teamIds.includes(t.id)))
  )
  const creditTeams = [
    ...new Map(
      liveTeams
        .filter(t => family.some(p => p.teamIds.includes(t.id)))
        .map(t => [t.id, { id: t.id, name: t.name }])
    ).values()
  ]
  const teams = await db.selectFrom('teams').select(['id', 'name']).execute()
  for (const game of games) {
    const division = divisions.find(s => s.id === game.division_id)
    if (division == null) continue
    const positions = umpirePositions(
      catalog,
      counts
        .filter(c => c.division_id === division.id)
        .map(c => ({
          typeId: c.type_id,
          required: c.required_count,
          optional: c.optional_count
        }))
    )
    if (positions.length === 0) continue
    if (
      view === 'schedule' &&
      filters.priorDivisions !== true &&
      calendarDateText(division.ends_on)! <
        new Intl.DateTimeFormat('en-CA', {
          timeZone: division.timezone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit'
        }).format(instant)
    )
      continue
    const { interval, start, end } = intervals.get(game.id)!
    if (
      !umpireTimeMatches(
        interval.startAt,
        filters.filterTimezone ?? filters.timezone ?? game.timezone,
        filters
      )
    )
      continue
    const requiredSlots = positions.filter(p => p.required).map(p => p.slot)
    const slots = positions.map(p => p.slot)
    const held = byGame.get(game.id) ?? []
    if (
      filters.levels != null &&
      filters.levels.length > 0 &&
      (!filters.levels.includes(division.level_id) ||
        requiredSlots.every(slot => held.some(a => a.slot === slot)))
    )
      continue
    const row: UmpireGameRow = {
      id: game.id,
      divisionId: division.id,
      divisionName: division.name,
      levelId: division.level_id,
      levelName: division.level_name,
      ...interval,
      timezone: game.timezone,
      date: gameDate(game),
      status: game.status,
      // An open side is TBD, with the id `''`.
      home:
        game.home_team_id == null
          ? OPEN_SIDE_NAME
          : teams.find(t => t.id === game.home_team_id)!.name,
      away:
        game.away_team_id == null
          ? OPEN_SIDE_NAME
          : teams.find(t => t.id === game.away_team_id)!.name,
      homeTeamId: wireSideId(game.home_team_id),
      awayTeamId: wireSideId(game.away_team_id),
      location:
        game.latitude != null && game.longitude != null
          ? `${game.latitude},${game.longitude}`
          : ([game.address?.trim() ?? '', game.venue?.trim() ?? ''].find(
              value => value !== ''
            ) ?? ''),
      venue: game.venue ?? '',
      field: game.field_id == null ? '' : (fieldNames.get(game.field_id) ?? ''),
      notes: game.notes ?? '',
      umpireNotes: Object.fromEntries(
        notes
          .filter(n => n.game_id === game.id)
          .map(n => [n.note_type_id, n.value])
      ),
      positions,
      assignments: {},
      conflicts: [],
      choices: {}
    }
    for (const a of held) {
      const p = await identity(a.user_id)
      const author = await authorIdentity(a.assigned_by)
      row.assignments[a.slot] = {
        userId: p.userId,
        name: p.name,
        displayName: p.displayName,
        assignedBy: author.userId,
        teams: await affiliations(p, division.id),
        canRemove:
          isAdmin ||
          ((family[0].userId === p.userId ||
            family[0].userId === author.userId) &&
            instant < new Date(game.start_at).getTime() - 15 * 60000)
      }
    }
    const availability = new Map(
      family.map(p => {
        let playing = false
        let umpiring = held.some(a => p.userIds.includes(a.user_id))
        for (const other of commitments.get(p.userId)!) {
          // These bounds contain every hard and soft conflict. Far-away history
          // never needs repeated date parsing or roster/assignment scans.
          if (other.end < start - 45 * 60000 || other.start > end + 45 * 60000)
            continue
          const hard = hardUmpireConflict(interval, other.interval)
          if (other.playing && hard) playing = true
          if (!other.playing && other.game.id !== game.id && hard)
            umpiring = true
          if (!other.playing && other.game.id === game.id) continue
          if (!softUmpireConflict(interval, other.interval)) continue
          row.conflicts.push({
            userId: p.userId,
            name: p.name,
            activity: other.playing ? 'playing' : 'already umpiring',
            gameId: other.game.id,
            time: gameDate(other.game),
            closeness: umpireCloseness(interval, other.interval)
          })
        }
        return [p.userId, { playing, umpiring }]
      })
    )
    for (const slot of slots)
      row.choices[slot] = eligible.map(p => {
        const certs = certifications.filter(
          c => p.userIds.includes(c.user_id) && c.level_id === division.level_id
        )
        const { playing, umpiring } = availability.get(p.userId)!
        // Rows reach here only inside the viewer's window, so only the
        // umpire role is left to check.
        const outsideSchedule =
          view === 'schedule' &&
          !roles.some(r => family[0].userIds.includes(r.user_id))
        const reason = outsideSchedule
          ? 'outside your umpire schedule'
          : playing
            ? 'already playing then'
            : umpiring
              ? 'already umpiring then'
              : !roles.some(r => p.userIds.includes(r.user_id))
                ? 'not an umpire for this league'
                : certs.length === 0 || !certs.some(c => c.enabled)
                  ? `not certified for ${division.level_name}`
                  : !certs.some(
                        c =>
                          c.type_id ===
                            positions.find(p => p.slot === slot)!.typeId &&
                          c.enabled
                      )
                    ? `not certified for ${positions.find(p => p.slot === slot)!.typeName}`
                    : null
        return { userId: p.userId, name: p.name, reason }
      })
    rows.push(row)
    keys.set(row.id, {
      id: row.id,
      start,
      day: localDate(start, filters.timezone ?? game.timezone),
      divisionId: division.id,
      divisionName: division.name,
      divisionPriority: division.priority,
      divisionStartsOn: calendarDateText(division.starts_on),
      levelName: division.level_name
    })
  }
  const order = umpireRowOrder(applied)
  rows.sort((a, b) => order(keys.get(a.id)!, keys.get(b.id)!))
  const names = await readerUmpireNames(
    db,
    reader,
    [...allPeople.values()].map(p => p.named)
  )
  if (names.size > 0)
    for (const row of rows) {
      const named = <T extends { userId: string; name: string }>(p: T): T => ({
        ...p,
        name: names.get(p.userId) ?? p.name
      })
      for (const [slot, held] of Object.entries(row.assignments))
        row.assignments[slot] = named(held)
      row.conflicts = row.conflicts.map(named)
      for (const [slot, choices] of Object.entries(row.choices))
        row.choices[slot] = choices.map(named)
    }
  return {
    schedule: {
      settings: {
        management: league.umpire_management,
        credits: league.umpire_credits,
        sort: leagueSort
      },
      levels: await levels(db, leagueId),
      types: catalog,
      noteTypes: notesCatalog,
      games: rows,
      creditTeams,
      viewerId: family[0].userId,
      isAdmin,
      view,
      sort: applied
    },
    keys
  }
}
/**
 * `schedule` a page at a time, in its sort.
 *
 * A row's conflicts and choices weigh every game against every other, and
 * `positions` are the whole filtered list's, so each page reads the schedule
 * whole and cuts its rows from it, whose decoding and drawing is what a page
 * saves. A cursor carries the sort it was read in, which an explicit `sort`
 * must match. `around` opens on the row the table opens on, at its place in
 * the sorted list: the game it names when that game is listed, else the
 * first under way or still to start in time order.
 */
export async function umpireSchedulePage(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  view: 'umpire' | 'schedule',
  filters: UmpireFilters,
  ask: Pick<UmpirePageQuery, 'cursor' | 'around' | 'limit'>,
  reader?: Reader,
  sort?: UmpireSortKey[]
): Promise<UmpireSchedulePage> {
  const cursor = ask.cursor
  if (cursor != null && sort != null && !sameUmpireSort(sort, cursor.sort))
    throw badRequest(
      `sort must be ${umpireSortText(cursor.sort)} with this cursor`
    )
  const { schedule: whole, keys } = await sortedSchedule(
    db,
    actor,
    leagueId,
    view,
    filters,
    reader,
    cursor?.sort ?? sort
  )
  const { games: rows, ...head } = whole
  const applied = head.sort!
  const key = (row: UmpireGameRow): UmpireSortRow => keys.get(row.id)!
  // `paged` always has one.
  const limit = ask.limit!
  // A notice's game opens the page where it is listed; a game not listed
  // (filtered out, or gone) opens it as `next` does.
  const asked =
    ask.around?.game == null
      ? undefined
      : rows.find(row => row.id === ask.around!.game)
  const opening =
    ask.around == null
      ? undefined
      : (asked ?? initialUmpireGame(inListOrder(rows, 'asc'), now()))
  return {
    ...head,
    ...(ask.around != null
      ? umpirePageAround(
          rows,
          Math.max(0, rows.indexOf(opening!)),
          limit,
          applied,
          key
        )
      : umpirePageOfHeld(rows, limit, applied, key, cursor)),
    anchorId: opening?.id ?? null,
    counts: null,
    positions: umpireColumns(head.types, rows)
  }
}
/** The `sort` a schedule read asks for; undefined when it asks for none. */
export function parseUmpireSortQuery(
  query: Record<string, unknown>
): UmpireSortKey[] | undefined {
  const value = query.sort
  if (value === undefined || value === '') return undefined
  const sort = typeof value === 'string' ? parseUmpireSort(value) : null
  if (sort == null) throw badRequest(umpireSortError('query'))
  return sort
}
export function parseUmpireFilters(
  query: Record<string, unknown>
): UmpireFilters {
  const list = (key: string): string[] => {
    const value = query[key]
    if (value == null || value === '') return []
    const values = Array.isArray(value) ? value : [value]
    if (values.some(v => typeof v !== 'string'))
      throw badRequest(`Supply ${key} filter strings`)
    return (values as string[]).flatMap(v => v.split(','))
  }
  const time = (key: string): string | undefined => {
    const value = query[key]
    if (value == null || value === '') return undefined
    if (typeof value !== 'string') throw badRequest('Supply one time')
    return value
  }
  if (
    query.priorDivisions != null &&
    query.priorDivisions !== 'true' &&
    query.priorDivisions !== 'false'
  )
    throw badRequest('Supply one priorDivisions boolean')
  return {
    ...(query.priorDivisions == null
      ? {}
      : { priorDivisions: query.priorDivisions === 'true' }),
    ...(query.timezone == null ? {} : { timezone: time('timezone') }),
    ...(query.filterTimezone == null
      ? {}
      : { filterTimezone: time('filterTimezone') }),
    levels: list('levels'),
    days: list('days').map(Number),
    from: time('from'),
    to: time('to')
  }
}
