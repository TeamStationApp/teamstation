import { type Kysely, type Selectable, sql } from 'kysely'

import { asTimedBlackouts } from '../../common/blackouts'
import {
  DEFAULT_EVENT_DURATION_MS,
  eventLocalRange
} from '../../common/eventTime'
import {
  coversGame,
  effectiveAvailability
} from '../../common/fieldAvailability'
import { calendarDateText } from '../../common/groupCreation'
import { leagueAvailability } from '../../common/leagueFieldWindows'
import {
  asFieldSize,
  asWeeklyHours,
  fieldSizeLabel,
  placeWhere
} from '../../common/venues'
import { asWindowPeriods } from '../../common/windowPeriods'
import type {
  Database,
  GameFieldWarningsTable,
  GamesTable
} from '../db/database'
import { readOnce, withRolesRead } from '../db/readOnce'
import { type Clock, realClock } from '../groups/requests'
import { schedulingRecipientsEach } from '../groups/rights'
import { leagueRowsOf, rowKey } from './leagueFieldWindows'
import { byVenueSql } from './mainFields'
import { collides, occupancy, teamEventHolds } from './occupancy'
import { bookingHold, leagueNames, venueRoles } from './ownership'
import { type Notice, recordNotices } from './venueNotices'
import { venueDefaults } from './venues'

export type FieldWarningKind =
  | 'conflict'
  | 'outsideAvailability'
  | 'fieldDeleted'
  | 'sizeRemoved'
  | 'practiceConflict'
  | 'bookedOver'
  | 'outsideOwnerTimes'

/** Something wrong with a game's field, said plainly. */
export interface FieldWarning {
  kind: FieldWarningKind
  /** The conflicting game's id; empty for the warnings with no other side. */
  otherRef: string
  message: string
  /**
   * For `bookedOver`: the other game was placed after this one, so the
   * warning says the other league booked over it.
   */
  otherLater?: boolean
}

type WarningRow = Selectable<GameFieldWarningsTable>

type GameRow = Pick<
  Selectable<GamesTable>,
  | 'id'
  | 'field_id'
  | 'field_size'
  | 'status'
  | 'start_at'
  | 'end_at'
  | 'home_team_id'
  | 'away_team_id'
  | 'timezone'
>

export interface FieldFacts {
  id: string
  /** Its venue, whose claims say who owns it. */
  venueId: string
  name: string
  venueName: string
  /**
   * True while the field is its venue's only live field and still named
   * Main field, so the venue's name alone names it.
   */
  byVenue: boolean
  sizes: string[]
  deleted: boolean
  switchMs: number
  availability: ReturnType<typeof effectiveAvailability>
}

/** What a field's warnings, and the Auto-Scheduler, need to know of it. */
export async function fieldFacts(
  db: Kysely<Database>,
  fieldIds: string[]
): Promise<Map<string, FieldFacts>> {
  if (fieldIds.length === 0) return new Map()
  // A copy, so no caller changes the facts another reads.
  return new Map(
    await readOnce(
      db,
      `venue_fields:${[...fieldIds].sort().join(',')}:facts`,
      async () => await readFieldFacts(db, fieldIds)
    )
  )
}

async function readFieldFacts(
  db: Kysely<Database>,
  fieldIds: string[]
): Promise<Map<string, FieldFacts>> {
  const rows = await db
    .selectFrom('venue_fields')
    .innerJoin('venues', 'venues.id', 'venue_fields.venue_id')
    .selectAll('venues')
    .select([
      'venue_fields.id as field_id',
      'venue_fields.name as field_name',
      'venue_fields.sizes',
      'venue_fields.starts_on',
      'venue_fields.ends_on',
      'venue_fields.hours',
      'venue_fields.windows',
      'venue_fields.blackouts',
      'venue_fields.timed_blackouts',
      'venue_fields.deleted_at',
      byVenueSql('venue_fields').as('by_venue')
    ])
    .where('venue_fields.id', 'in', fieldIds)
    .execute()
  return new Map(
    rows.map(row => [
      row.field_id,
      {
        id: row.field_id,
        venueId: row.id,
        name: row.field_name,
        venueName: row.name,
        byVenue: row.by_venue === true,
        sizes: row.sizes,
        deleted: row.deleted_at != null,
        switchMs: row.size_switch_minutes * 60 * 1000,
        availability: effectiveAvailability(venueDefaults(row), {
          startsOn: calendarDateText(row.starts_on),
          endsOn: calendarDateText(row.ends_on),
          windows: row.windows == null ? null : asWindowPeriods(row.windows),
          hours: row.hours == null ? null : asWeeklyHours(row.hours),
          timedBlackouts: asTimedBlackouts(row.timed_blackouts ?? []),
          blackouts: Array.isArray(row.blackouts)
            ? row.blackouts.map(value => calendarDateText(value)!)
            : []
        })
      }
    ])
  )
}

/** Whether a game is one its warnings still matter for. */
function upcoming(game: GameRow, now: Date): boolean {
  return (
    game.field_id != null &&
    game.status === 'scheduled' &&
    game.start_at.getTime() > now.getTime()
  )
}

/**
 * Each game's league, from its own row: its division's league, or with none
 * the league both its teams belong to; null for a game of no league, which
 * holds its field for everyone.
 */
async function gameLeagues(
  db: Kysely<Database>,
  gameIds: string[]
): Promise<Map<string, string | null>> {
  if (gameIds.length === 0) return new Map()
  const rows = await db
    .selectFrom('games')
    .leftJoin('divisions', 'divisions.id', 'games.division_id')
    .leftJoin('teams as home', 'home.id', 'games.home_team_id')
    .leftJoin('teams as away', 'away.id', 'games.away_team_id')
    .select([
      'games.id',
      'divisions.league_id as division_league',
      'home.league_id as home_league',
      'away.league_id as away_league'
    ])
    .where('games.id', 'in', gameIds)
    .execute()
  return new Map(rows.map(row => [row.id, leagueOfRow(row)]))
}

/** A game's league from its division's, or its two teams' when they share one. */
function leagueOfRow(row: {
  division_league: string | null
  home_league: string | null
  away_league: string | null
}): string | null {
  return (
    row.division_league ??
    (row.home_league != null && row.home_league === row.away_league
      ? row.home_league
      : null)
  )
}

/** What judging games gives a refresh besides their warnings. */
interface Judged {
  warnings: Map<string, FieldWarning[]>
  /** Each judged game's league, null for none. */
  leagues: Map<string, string | null>
  /**
   * Overlaps an owner's game passes over, by `pair`: a `bookedOver` it held
   * before its league came to own the venue is kept with its order.
   */
  silenced: Set<string>
}

/** One game's overlap with another booking, as a key. */
function pair(gameId: string, otherRef: string): string {
  return `${gameId}\u0000${otherRef}`
}

/**
 * The warnings of the games asked for: a field deleted, a field that can no
 * longer be set up in the game's size, a field not open then, and other
 * bookings of the field that run into the game. Only upcoming, scheduled
 * games have any.
 *
 * Owners' bookings come first on their venue's fields. An owner's game
 * carries nothing for a booking of a league that does not own the venue.
 * A game of such a league that overlaps another league's game is booked
 * over it (`bookedOver`, worded by which of the two came later), and one
 * inside its own league's times but outside the owners' falls outside
 * their times (`outsideOwnerTimes`). Each game is judged on its own
 * league's times for its field.
 */
export async function warningsOf(
  db: Kysely<Database>,
  games: GameRow[],
  clock: Clock = realClock,
  known?: ReadonlyMap<string, string | null>
): Promise<Map<string, FieldWarning[]>> {
  return (await judge(db, games, clock, new Set(), undefined, known)).warnings
}

/** What holds each field, in the order it was read, so a game reads its own's. */
function onFields<T extends { fieldId: string | null }>(
  holds: readonly T[]
): Map<string, T[]> {
  const fields = new Map<string, T[]>()
  for (const hold of holds) {
    const { fieldId } = hold
    if (fieldId == null) continue
    const own = fields.get(fieldId)
    if (own === undefined) fields.set(fieldId, [hold])
    else own.push(hold)
  }
  return fields
}

/**
 * `warningsOf`, with each game's league. `named` are the games the caller
 * placed, moved or approved: a new `bookedOver` whose other game is named,
 * and whose own is not, came first. `told` holds the stored rows that word
 * a `bookedOver` already stored; without them they are read once a game is
 * booked over another, as the leagues' names are once a warning names one.
 * `known` holds games' leagues read with the games.
 */
async function judge(
  db: Kysely<Database>,
  games: GameRow[],
  clock: Clock,
  named: ReadonlySet<string>,
  told: WarningRow[] | undefined,
  known?: ReadonlyMap<string, string | null>
): Promise<Judged> {
  const now = clock.now()
  const live = games.filter(game => upcoming(game, now))
  const fieldIds = [...new Set(live.map(game => game.field_id!))]
  const facts = await fieldFacts(db, fieldIds)
  const roles = await venueRoles(
    db,
    [...facts.values()].map(field => field.venueId),
    clock
  )
  const unknown = live.filter(game => known?.has(game.id) !== true)
  const leagues = new Map([
    ...(known ?? []),
    ...(await gameLeagues(
      db,
      unknown.map(game => game.id)
    ))
  ])
  const rows = await leagueRowsOf(
    db,
    live.flatMap(game => {
      const league = leagues.get(game.id)
      return league == null
        ? []
        : [{ leagueId: league, fieldId: game.field_id! }]
    })
  )
  const bookings = onFields(await occupancy(db, { fieldIds, from: now }, clock))
  const practices = onFields(
    (await teamEventHolds(db, { fieldIds, from: now })).fieldHolds
  )
  // Warnings worded by a league's name, and overlaps worded by which game
  // came later: their reads wait for a game that meets one.
  const naming: Array<{
    warning: FieldWarning
    leagueId: string
    word: (name: string) => string
  }> = []
  const overlaps: Array<{ warning: FieldWarning; gameId: string }> = []
  const silenced = new Set<string>()
  const result = new Map<string, FieldWarning[]>(
    games.map(game => [game.id, []])
  )
  for (const game of live) {
    const field = facts.get(game.field_id!)
    if (field == null || field.sizes.length === 0) continue
    const where = placeWhere(field)
    const warnings = result.get(game.id)!
    if (field.deleted) {
      warnings.push({
        kind: 'fieldDeleted',
        otherRef: '',
        message: `${where} was deleted. Choose another field for this game.`
      })
      continue
    }
    if (game.field_size != null && !field.sizes.includes(game.field_size))
      warnings.push({
        kind: 'sizeRemoved',
        otherRef: '',
        message: `${where} can no longer be set up as ${fieldSizeLabel(asFieldSize(game.field_size))}. Choose another field or size for this game.`
      })
    const league = leagues.get(game.id) ?? null
    const role = roles.get(field.venueId)
    const owners = role?.owners ?? []
    const start = game.start_at.getTime()
    const end = game.end_at?.getTime() ?? start + DEFAULT_EVENT_DURATION_MS
    const covered = (availability: FieldFacts['availability']): boolean =>
      coversGame(
        availability,
        new Date(start).toISOString(),
        new Date(end).toISOString()
      )
    const own = leagueAvailability(
      field.availability,
      league == null ? null : (rows.get(rowKey(league, field.id)) ?? null),
      { owner: league != null && role?.keepers.has(league) === true }
    )
    if (!covered(own))
      warnings.push({
        kind: 'outsideAvailability',
        otherRef: '',
        message: `${where} is not open for all of this game.`
      })
    else if (
      league != null &&
      owners.length > 0 &&
      !owners.includes(league) &&
      !covered(field.availability)
    ) {
      const warning: FieldWarning = {
        kind: 'outsideOwnerTimes',
        otherRef: '',
        message: ''
      }
      warnings.push(warning)
      naming.push({
        warning,
        leagueId: owners[0],
        word: name => `Outside ${name}’s times for ${where}.`
      })
    }
    for (const practice of practices.get(field.id) ?? []) {
      if (start >= practice.end || practice.start >= end) continue
      const hold = bookingHold(owners, league, practice.leagueId)
      if (hold === 'none') continue
      const time = new Intl.DateTimeFormat('en-US', {
        timeZone: field.availability.timezone,
        hour: 'numeric',
        minute: '2-digit'
      })
      const place = field.byVenue ? field.venueName : field.name
      const when = `from ${time.format(practice.start)} to ${time.format(practice.end)}`
      const warning: FieldWarning = {
        kind: 'practiceConflict',
        otherRef: practice.key,
        message: `A practice is booked on ${place} ${when}`
      }
      warnings.push(warning)
      // Another league's practice is named, as a game booked over is, with
      // no cause: an owner's practice lands on this game's time whether or
      // not free time was left, and either may have come first.
      if (hold === 'soft')
        naming.push({
          warning,
          leagueId: practice.leagueId!,
          word: name => `${name}’s practice is booked on ${place} ${when}.`
        })
    }
    for (const other of bookings.get(field.id) ?? []) {
      if (other.key === game.id) continue
      const mine = { start, end, size: game.field_size }
      if (!collides(mine, other, field.switchMs)) continue
      const hold = bookingHold(owners, league, other.leagueId)
      const overlap = collides(mine, other, 0)
      if (hold === 'none') {
        if (overlap) silenced.add(pair(game.id, other.key))
        continue
      }
      if (hold === 'soft' && overlap) {
        const warning: FieldWarning = {
          kind: 'bookedOver',
          otherRef: other.key,
          message: '',
          otherLater: named.has(other.key) && !named.has(game.id)
        }
        warnings.push(warning)
        overlaps.push({ warning, gameId: game.id })
        naming.push({
          warning,
          leagueId: other.leagueId!,
          word: name =>
            warning.otherLater === true
              ? `${name} booked a game over this one.`
              : `Booked over ${name}’s game: no free time was left.`
        })
        continue
      }
      warnings.push({
        kind: 'conflict',
        otherRef: other.key,
        message: overlap
          ? `Another game is booked on ${where} at the same time.`
          : `Another game on ${where} is too close to this one to change the field’s size.`
      })
    }
  }
  // A `bookedOver` already stored keeps its wording, and one stored as a
  // `conflict` while both leagues owned the venue the order it carried.
  if (overlaps.length > 0) {
    const rows =
      told ??
      (await db
        .selectFrom('game_field_warnings')
        .selectAll()
        .where('game_id', 'in', [
          ...new Set(overlaps.map(({ gameId }) => gameId))
        ])
        .where('kind', 'in', ['bookedOver', 'conflict'])
        .execute())
    const stored = new Map<string, boolean>()
    const carried = new Set<string>()
    for (const row of rows)
      if (row.kind === 'bookedOver')
        stored.set(pair(row.game_id, row.other_ref), row.other_later)
      else if (row.kind === 'conflict' && row.other_later)
        carried.add(pair(row.game_id, row.other_ref))
    for (const { warning, gameId } of overlaps) {
      const key = pair(gameId, warning.otherRef)
      warning.otherLater =
        stored.get(key) ?? (warning.otherLater === true || carried.has(key))
    }
  }
  if (naming.length > 0) {
    const names = new Map(
      (
        await leagueNames(db, [
          ...new Set(naming.map(({ leagueId }) => leagueId))
        ])
      ).map(league => [league.id, league.name])
    )
    for (const { warning, leagueId, word } of naming)
      warning.message = word(names.get(leagueId) ?? 'League')
  }
  return { warnings: result, leagues, silenced }
}

const GAME_COLUMNS = [
  'id',
  'field_id',
  'field_size',
  'status',
  'start_at',
  'end_at',
  'home_team_id',
  'away_team_id',
  'timezone'
] as const

/** One game's warnings, for its page, its league read with it. */
export async function gameFieldWarnings(
  db: Kysely<Database>,
  gameId: string,
  clock: Clock = realClock
): Promise<FieldWarning[]> {
  const game = await db
    .selectFrom('games')
    .leftJoin('divisions', 'divisions.id', 'games.division_id')
    .leftJoin('teams as home', 'home.id', 'games.home_team_id')
    .leftJoin('teams as away', 'away.id', 'games.away_team_id')
    .select([
      ...GAME_COLUMNS.map(column => `games.${column}` as const),
      'divisions.league_id as division_league',
      'home.league_id as home_league',
      'away.league_id as away_league'
    ])
    .where('games.id', '=', gameId)
    .executeTakeFirst()
  if (game == null) return []
  const known = new Map([[game.id, leagueOfRow(game)]])
  return (await warningsOf(db, [game], clock, known)).get(game.id) ?? []
}

/** The same overlap, or the same game outside times, under another kind. */
const SAME_WARNING: Partial<Record<FieldWarningKind, FieldWarningKind>> = {
  conflict: 'bookedOver',
  bookedOver: 'conflict',
  outsideAvailability: 'outsideOwnerTimes',
  outsideOwnerTimes: 'outsideAvailability'
}

/**
 * Brings the announced warnings of the games on these fields, and of any
 * other games named, up to date: a new warning is told to the staff of
 * both teams once, and a warning that has cleared is forgotten, so it is
 * told again if it comes back. Runs in the transaction of the write that
 * changed the field or its games.
 *
 * `newWarnings` says who hears a new warning: everyone (`notify`); with
 * `record`, nobody about the games of `publishingLeagueIds`, the leagues
 * publishing (null for games of no league), while another league's game,
 * which an owner's publication can now land on, is told as `notify` tells it;
 * and with `ignore`, a bulk clearing, nobody, storing no new warning. A new
 * warning that is an old one under another kind (an overlap turning `bookedOver` or `conflict`, a game
 * outside times turning `outsideAvailability` or `outsideOwnerTimes`)
 * replaces it, told to nobody, in every mode, a `conflict` keeping the
 * order its `bookedOver` stored. A `bookedOver` an owner's game passes over
 * only because its league came to own the venue is kept while the two still
 * overlap, so it comes back with its order, and untold, once that ends.
 *
 * Its statements grow with neither the warnings nor the teams told: one
 * delete, one insert, one read of the told games' teams and one write of
 * the notices.
 */
export async function refreshFieldWarnings(
  db: Kysely<Database>,
  fieldIds: Array<string | null | undefined>,
  clock: Clock = realClock,
  gameIds: string[] = [],
  newWarnings: 'notify' | 'record' | 'ignore' = 'notify',
  publishingLeagueIds: ReadonlyArray<string | null> = [null]
): Promise<void> {
  const fields = [...new Set(fieldIds.filter((id): id is string => id != null))]
  if (fields.length === 0 && gameIds.length === 0) return
  // The fields' upcoming games, the ones still holding a warning told
  // before (so it is forgotten once they are past), and the games named.
  const games = await db
    .selectFrom('games')
    .select([...GAME_COLUMNS])
    .where(eb =>
      eb.or([
        ...(fields.length === 0
          ? []
          : [
              eb.and([
                eb('field_id', 'in', fields),
                eb.or([
                  eb.and([
                    eb('status', '=', 'scheduled'),
                    eb('start_at', '>', clock.now())
                  ]),
                  eb.exists(
                    eb
                      .selectFrom('game_field_warnings as w')
                      .select(sql.lit(1).as('one'))
                      .whereRef('w.game_id', '=', 'games.id')
                  )
                ])
              ])
            ]),
        ...(gameIds.length === 0 ? [] : [eb('id', 'in', gameIds)])
      ])
    )
    .execute()
  if (games.length === 0) return
  const told = await db
    .selectFrom('game_field_warnings')
    .selectAll()
    .where(
      'game_id',
      'in',
      games.map(game => game.id)
    )
    .execute()
  const {
    warnings: current,
    leagues,
    silenced
  } = await judge(db, games, clock, new Set(gameIds), told)
  const key = (kind: string, ref: string): string => `${kind}\u0000${ref}`
  const cleared: WarningRow[] = []
  const added: Array<{
    game: GameRow
    warning: FieldWarning
    rekind: boolean
  }> = []
  for (const game of games) {
    const warnings = current.get(game.id) ?? []
    const wanted = new Set(warnings.map(w => key(w.kind, w.otherRef)))
    const had = told.filter(row => row.game_id === game.id)
    const known = new Set(had.map(row => key(row.kind, row.other_ref)))
    for (const row of had)
      if (
        !wanted.has(key(row.kind, row.other_ref)) &&
        !(
          row.kind === 'bookedOver' &&
          silenced.has(pair(row.game_id, row.other_ref))
        )
      )
        cleared.push(row)
    for (const warning of warnings) {
      if (known.has(key(warning.kind, warning.otherRef))) continue
      const was = SAME_WARNING[warning.kind]
      const rekind =
        was != null &&
        had.some(row => row.kind === was && row.other_ref === warning.otherRef)
      // A bulk clearing is silent. It keeps an overlap already told under
      // its new kind, and leaves unrelated new warnings eligible for the
      // next ordinary notification.
      if (newWarnings === 'ignore' && !rekind) continue
      added.push({ game, warning, rekind })
    }
  }
  if (cleared.length > 0)
    await db
      .deleteFrom('game_field_warnings')
      .where(eb =>
        eb(
          eb.refTuple('game_id', 'kind', 'other_ref'),
          'in',
          cleared.map(row => eb.tuple(row.game_id, row.kind, row.other_ref))
        )
      )
      .execute()
  if (added.length === 0) return
  const inserted = new Set(
    (
      await db
        .insertInto('game_field_warnings')
        .values(
          added.map(({ game, warning, rekind }) => ({
            game_id: game.id,
            kind: warning.kind,
            other_ref: warning.otherRef,
            // A re-kinded overlap carries the order of the row it replaces,
            // for when it turns back; with none known, the first words.
            other_later: rekind
              ? told.some(
                  row =>
                    row.game_id === game.id &&
                    row.kind === SAME_WARNING[warning.kind] &&
                    row.other_ref === warning.otherRef &&
                    row.other_later
                )
              : warning.otherLater === true
          }))
        )
        .onConflict(oc =>
          oc.columns(['game_id', 'kind', 'other_ref']).doNothing()
        )
        .returning(['game_id', 'kind', 'other_ref'])
        .execute()
    ).map(row => key(row.game_id, key(row.kind, row.other_ref)))
  )
  const telling = added.filter(
    ({ game, warning, rekind }) =>
      !rekind &&
      newWarnings !== 'ignore' &&
      (newWarnings === 'notify' ||
        !publishingLeagueIds.includes(leagues.get(game.id) ?? null)) &&
      inserted.has(key(game.id, key(warning.kind, warning.otherRef)))
  )
  if (telling.length === 0) return
  await withRolesRead(db, async () => {
    const names = await toldTeams(db, telling)
    // Each team's staff found once: a game's two teams hear each of its
    // warnings, and the same teams play many of the games told.
    const recipients = await schedulingRecipientsEach(
      db,
      telling.map(({ game }) => [
        { kind: 'team', id: game.home_team_id },
        { kind: 'team', id: game.away_team_id }
      ])
    )
    const notices: Notice[] = []
    for (const [i, { game, warning }] of telling.entries())
      notices.push({
        type: 'fieldWarning',
        actorId: null,
        recipients: recipients[i],
        title: `Field warning: ${names.get(game.away_team_id) ?? 'Away'} at ${names.get(game.home_team_id) ?? 'Home'}`,
        description: `${warning.message} ${eventLocalRange(
          game.start_at.toISOString(),
          game.end_at?.toISOString(),
          game.timezone
        )}.`,
        metadata: { gameId: game.id, kind: warning.kind }
      })
    await recordNotices(db, notices)
  })
}

/**
 * The told games' teams' names, read once with the facts their recipients
 * are found by: each team's, and its custodian teams' a level at a time,
 * seeded as `teamFacts` reads them, so finding each game's staff reads no
 * team on its own.
 */
async function toldTeams(
  db: Kysely<Database>,
  telling: Array<{ game: GameRow }>
): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  const seen = new Set<string>()
  let teamIds = [
    ...new Set(
      telling.flatMap(({ game }) => [game.home_team_id, game.away_team_id])
    )
  ]
  while (teamIds.length > 0) {
    const found = await db
      .selectFrom('teams')
      .select([
        'id',
        'name',
        'kind',
        'custodian_type',
        'custodian_id',
        'merged_into'
      ])
      .where('id', 'in', teamIds)
      .execute()
    const byId = new Map(found.map(row => [row.id, row]))
    for (const id of teamIds) {
      seen.add(id)
      const team = byId.get(id)
      if (team != null && !names.has(id)) names.set(id, team.name)
      await readOnce(db, `teams:${id}:facts`, async () =>
        team == null
          ? undefined
          : {
              id: team.id,
              kind: team.kind,
              custodian_type: team.custodian_type,
              custodian_id: team.custodian_id,
              merged_into: team.merged_into
            }
      )
    }
    teamIds = [
      ...new Set(
        found
          .filter(
            team => team.custodian_type === 'team' && team.custodian_id != null
          )
          .map(team => team.custodian_id!)
      )
    ].filter(id => !seen.has(id))
  }
  return names
}
