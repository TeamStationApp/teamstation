import { addDays } from '../../../common/calendarDates'
import { weekdayOf } from '../../../common/fieldAvailability'
import { makeId } from '../../../common/ids'
import type { WeekdayHours } from '../../../common/weeklyHours'
import { wallInstant } from '../../../common/weeklyHours'
import { weeklyWindow, type WindowPeriod } from '../../../common/windowPeriods'
import { atomic } from '../../db/atomic'
import { addManagement } from '../../groups/participation'
import { coordinateColumns } from '../../location/places'
import { grantStartingCredits } from '../../sponsors/credits'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

/*
 * The world `run-leagues` (`runRunLeagues`): leagues an Auto-Scheduler run
 * schedules together, for the scheduling-improvements specs and their
 * before screenshots.
 *
 * - `admin` administers Westside, Eastside and Northside; `southsideAdmin`
 *   administers Southside, which `admin` does not.
 * - Each league has a past and a current season, each holding Majors (5
 *   teams) and Minors (6 teams); a league's teams play in both seasons.
 * - Each league claims its own venue, `<League> Park <nonce>`, with Field 1
 *   and Field 2 (46/60 and 50/70; weekdays 5–9 PM and Saturdays 9 AM–5 PM),
 *   and keeps league field times on both: the same hours.
 * - Each current-season division has its schedule settings: 8 regular
 *   games, 46/60, 90-minute games with 15 minutes between, a Saturday
 *   9 AM–5 PM game window over the 8 weeks from `windowStartsOn` (a Monday at
 *   least a week away), and its league's two fields; and each league's setup
 *   chooses its current divisions and both fields, so a build of one league
 *   runs as it stands.
 * - Westside Majors and Eastside Majors each have four final games, two on
 *   each of the two Saturdays more than two weeks back, so their standings
 *   and stats count them.
 *
 * Leagues are `<League> <nonce>` (`Westside 1a2b3c4d`) and their venues
 * `<League> Park <nonce>`; seasons, divisions and teams are named inside
 * their league (`Spring`, `Majors`, `Westside Hawks`).
 *
 * Manifest ids: `<league>League`, `<league>Venue`, `<league>Field1`,
 * `<league>Field2`, `<league><Season>Season` (`westsideCurrentSeason`),
 * `<league><Season><Division>` (`westsideCurrentMajors`),
 * `<league>Team<Mascot>` (`westsideTeamHawks`), and
 * `<league>Game<n>` for the final games, n from 1.
 */

export const WORLD = 'run-leagues'

export const TIMEZONE = 'America/Los_Angeles'

/** The leagues, `admin`'s three first. */
export const LEAGUES = ['Westside', 'Eastside', 'Northside', 'Southside']

export const ADMINISTERED = ['Westside', 'Eastside', 'Northside']

export const MAJORS = ['Hawks', 'Owls', 'Foxes', 'Comets', 'Bears']
export const MINORS = [
  'Rockets',
  'Otters',
  'Herons',
  'Pelicans',
  'Kestrels',
  'Terns'
]

/** Every field's hours: weekdays 5–9 PM and Saturdays 9 AM–5 PM. */
export const FIELD_HOURS: WeekdayHours[] = [
  ...[1, 2, 3, 4, 5].map(weekday => ({
    weekday,
    start: '17:00',
    end: '21:00'
  })),
  { weekday: 6, start: '09:00', end: '17:00' }
]

export const SATURDAY_WINDOW: WeekdayHours[] = [
  { weekday: 6, start: '09:00', end: '17:00' }
]

export const RUN_SETTINGS = {
  fieldSize: '46/60',
  gameMinutes: 90,
  bufferMinutes: 15,
  regularGames: 8,
  weeks: 8
} as const

const DAY_MS = 86_400_000

type Db = WorldContext['db']

/** The Monday at least a week after `now`, so a build has time to run. */
export function windowStartsOn(now: Date): string {
  const today = now.toISOString().slice(0, 10)
  const week = addDays(today, 7)
  return addDays(week, (8 - weekdayOf(week)) % 7)
}

/** `key` in camel case: `Westside` → `westside`. */
export function keyOf(name: string): string {
  return name[0].toLowerCase() + name.slice(1)
}

export async function insertLeague(
  db: Db,
  name: string,
  admin: string,
  now: Date
): Promise<string> {
  const locality = {
    city: 'Demo City',
    region: 'Demo Region',
    country: 'US',
    placeId: null,
    timezone: TIMEZONE
  }
  const id = makeId('league')
  await db
    .insertInto('leagues')
    .values({
      id,
      name,
      short_name: null,
      website: null,
      logo_path: null,
      logo_sha256: null,
      logo_source: null,
      logo_updated_at: null,
      notes: null,
      era_innings: null,
      fence_distance_ft: null,
      locality: JSON.stringify(locality),
      ...coordinateColumns(locality)
    })
    .execute()
  // As a league made through the API: its sponsor credits.
  await grantStartingCredits(db, id)
  await grantRole(db, admin, 'league', id, now)
  return id
}

export async function grantRole(
  db: Db,
  userId: string,
  scope: 'league' | 'division' | 'team',
  scopeId: string,
  now: Date,
  role: 'admin' | 'coach' = 'admin'
): Promise<void> {
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: userId,
      scope_type: scope,
      scope_id: scopeId,
      role,
      granted_by: userId,
      granted_at: now
    })
    .execute()
}

export async function insertSeason(
  db: Db,
  league: string,
  made: {
    name: string
    startsOn: string
    endsOn: string
    /** `TIMEZONE` by default. */
    timezone?: string
  }
): Promise<string> {
  const id = makeId('season')
  await db
    .insertInto('seasons')
    .values({
      id,
      league_id: league,
      name: made.name,
      starts_on: made.startsOn,
      ends_on: made.endsOn,
      timezone: made.timezone ?? TIMEZONE
    })
    .execute()
  return id
}

export async function insertDivision(
  db: Db,
  made: {
    league: string
    season: string | null
    name: string
    startsOn: string
    endsOn: string
  }
): Promise<string> {
  const id = makeId('division')
  await db
    .insertInto('divisions')
    .values({
      id,
      league_id: made.league,
      season_id: made.season,
      name: made.name,
      timezone: TIMEZONE,
      year: Number(made.startsOn.slice(0, 4)),
      starts_on: made.startsOn,
      ends_on: made.endsOn
    })
    .execute()
  return id
}

/** A team of the league, managed by `parent`, playing there and in `divisions`. */
export async function insertTeam(
  db: Db,
  made: { name: string; league: string; parent: string; divisions: string[] }
): Promise<string> {
  const locality = {
    city: 'Demo City',
    region: 'Demo Region',
    country: 'US',
    placeId: null,
    timezone: TIMEZONE
  }
  const id = makeId('team')
  await db
    .insertInto('teams')
    .values({
      id,
      name: made.name,
      league_id: made.league,
      locality: JSON.stringify(locality),
      ...coordinateColumns(locality),
      created_from: 'manual',
      kind: 'full'
    })
    .execute()
  await atomic(db, async trx => {
    await addManagement(trx, [{ teamId: id, divisionId: made.parent }])
  })
  const others = made.divisions.filter(division => division !== made.parent)
  if (others.length > 0)
    await db
      .insertInto('division_teams')
      .values(
        others.map(division => ({
          division_id: division,
          team_id: id,
          active: true
        }))
      )
      .execute()
  return id
}

/** A venue claimed by `league` (approved now), with its named fields. */
export async function insertVenue(
  db: Db,
  made: {
    placeId: string
    name: string
    league: string
    admin: string
    fields: Array<{ name: string; sizes: string[] }>
    hours: WeekdayHours[]
    latitude: number
    longitude: number
  },
  now: Date
): Promise<{ venue: string; fields: string[] }> {
  const venue = makeId('venue')
  await db
    .insertInto('venues')
    .values({
      id: venue,
      google_place_id: made.placeId,
      name: made.name,
      address: `1 ${made.name} Way, Demo City`,
      latitude: made.latitude,
      longitude: made.longitude,
      timezone: TIMEZONE
    })
    .execute()
  await db
    .insertInto('venue_claims')
    .values({
      id: makeId('venueClaim'),
      venue_id: venue,
      league_id: made.league,
      kind: 'claim',
      requested_by: made.admin,
      status: 'approved',
      // Requested a week ago and approved now, as a claim must be.
      requested_at: new Date(now.getTime() - 7 * DAY_MS),
      approves_at: now,
      decided_by: made.admin,
      decided_at: now
    })
    .execute()
  const fields: string[] = []
  for (const field of made.fields) {
    const id = makeId('venueField')
    fields.push(id)
    await db
      .insertInto('venue_fields')
      .values({
        id,
        venue_id: venue,
        name: field.name,
        sizes: field.sizes,
        hours: JSON.stringify(made.hours),
        windows: JSON.stringify(weeklyWindow(made.hours)),
        blackouts: []
      })
      .execute()
  }
  return { venue, fields }
}

/** A league's own times on fields, as its Field Manager saves them. */
export async function insertLeagueFieldTimes(
  db: Db,
  league: string,
  fields: string[],
  hours: WeekdayHours[]
): Promise<void> {
  await db
    .insertInto('league_field_windows')
    .values(
      fields.map(field => ({
        league_id: league,
        field_id: field,
        windows: JSON.stringify(weeklyWindow(hours)),
        blackouts: []
      }))
    )
    .execute()
}

/** A division's Auto-Scheduler settings, regular games only. */
export async function insertGameSettings(
  db: Db,
  division: string,
  made: {
    fieldIds: string[]
    fieldSize: string
    gameMinutes: number
    bufferMinutes: number
    regularGames: number
    startsOn: string
    endsOn: string
    windows: WindowPeriod[]
  }
): Promise<void> {
  await db
    .insertInto('division_schedule_settings')
    .values({
      division_id: division,
      field_ids: made.fieldIds,
      field_size: made.fieldSize,
      game_minutes: made.gameMinutes,
      buffer_minutes: made.bufferMinutes,
      regular_games: made.regularGames,
      exhibition_games: 0,
      doubleheaders: 'ifNecessary',
      max_games_on_weekdays: 200,
      max_games_on_weekend: 200,
      prefer_game_on: 'weekend',
      starts_on: made.startsOn,
      ends_on: made.endsOn,
      blackouts: [],
      windows: JSON.stringify(made.windows)
    })
    .execute()
}

/** A game between two teams of a division, on a field, at local wall times. */
export async function insertGame(
  db: Db,
  made: {
    division: string
    home: string
    away: string
    date: string
    start: string
    end: string
    field: { id: string; venue: string; size: string }
    final?: { home: number; away: number }
  },
  now: Date
): Promise<string> {
  const id = makeId('game')
  await db
    .insertInto('games')
    .values({
      id,
      home_team_id: made.home,
      away_team_id: made.away,
      division_id: made.division,
      start_at: new Date(wallInstant(made.date, made.start, TIMEZONE)),
      end_at: new Date(wallInstant(made.date, made.end, TIMEZONE)),
      timezone: TIMEZONE,
      venue: made.field.venue,
      field_id: made.field.id,
      field_size: made.field.size,
      status: made.final == null ? 'scheduled' : 'final',
      home_score: made.final?.home ?? null,
      away_score: made.final?.away ?? null,
      linescore: null,
      ingest_message: null,
      currentPlay: null,
      pregame: null,
      fence_distance_ft: null,
      lineup_started_at: null,
      lineups_digest: null,
      scoring_mutation: null,
      scoring_authorship: null,
      withdrawn_at: null,
      created_at: now,
      updated_at: now
    })
    .execute()
  return id
}

/** Invented people, with MLB players' names. */
const PEOPLE: Record<string, Person> = {
  admin: { first: 'Clayton', last: 'Kershaw' },
  southsideAdmin: { first: 'Walker', last: 'Buehler' }
}

/** The final games of a Majors division: home, away and score. */
const FINALS: Array<[number, number, number, number]> = [
  [0, 1, 5, 3],
  [2, 3, 2, 4],
  [4, 0, 6, 2],
  [1, 2, 7, 1]
]

export async function runRunLeagues(
  context: WorldContext,
  now = new Date()
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, WORLD, role, person)
  const ids: Record<string, string> = {}
  const startsOn = windowStartsOn(now)
  const windowEndsOn = addDays(startsOn, RUN_SETTINGS.weeks * 7 - 1)
  // The current season began four weeks before the game window; the past
  // one a year before that.
  const current = {
    name: 'Spring',
    startsOn: addDays(startsOn, -28),
    endsOn: windowEndsOn
  }
  const past = {
    name: 'Last spring',
    startsOn: addDays(current.startsOn, -364),
    endsOn: addDays(current.endsOn, -364)
  }
  for (const [index, league] of LEAGUES.entries()) {
    const key = keyOf(league)
    const admin = ADMINISTERED.includes(league)
      ? accounts.admin
      : accounts.southsideAdmin
    const leagueId = await insertLeague(
      db,
      `${league} ${nonce}`,
      admin.userId,
      now
    )
    ids[`${key}League`] = leagueId
    const park = await insertVenue(
      db,
      {
        placeId: `fixture:${WORLD}:${key}:${nonce}`,
        name: `${league} Park ${nonce}`,
        league: leagueId,
        admin: admin.userId,
        fields: [
          { name: 'Field 1', sizes: ['46/60', '50/70'] },
          { name: 'Field 2', sizes: ['46/60', '50/70'] }
        ],
        hours: FIELD_HOURS,
        latitude: 34.05 + index * 0.02,
        longitude: -118.25 - index * 0.02
      },
      now
    )
    ids[`${key}Venue`] = park.venue
    ids[`${key}Field1`] = park.fields[0]
    ids[`${key}Field2`] = park.fields[1]
    await insertLeagueFieldTimes(db, leagueId, park.fields, FIELD_HOURS)
    const divisions: Record<string, Record<string, string>> = {}
    for (const [season, made] of [
      ['Past', past],
      ['Current', current]
    ] as const) {
      const seasonId = await insertSeason(db, leagueId, made)
      ids[`${key}${season}Season`] = seasonId
      divisions[season] = {}
      for (const division of ['Majors', 'Minors']) {
        const id = await insertDivision(db, {
          league: leagueId,
          season: seasonId,
          name: division,
          startsOn: made.startsOn,
          endsOn: made.endsOn
        })
        divisions[season][division] = id
        ids[`${key}${season}${division}`] = id
      }
    }
    const teams: Record<string, string[]> = { Majors: [], Minors: [] }
    for (const [division, mascots] of [
      ['Majors', MAJORS],
      ['Minors', MINORS]
    ] as const) {
      for (const mascot of mascots) {
        const team = await insertTeam(db, {
          name: `${league} ${mascot}`,
          league: leagueId,
          parent: divisions.Current[division],
          divisions: [divisions.Past[division], divisions.Current[division]]
        })
        teams[division].push(team)
        ids[`${key}Team${mascot}`] = team
      }
    }
    for (const division of ['Majors', 'Minors'])
      await insertGameSettings(db, divisions.Current[division], {
        fieldIds: park.fields,
        fieldSize: RUN_SETTINGS.fieldSize,
        gameMinutes: RUN_SETTINGS.gameMinutes,
        bufferMinutes: RUN_SETTINGS.bufferMinutes,
        regularGames: RUN_SETTINGS.regularGames,
        startsOn,
        endsOn: windowEndsOn,
        windows: [
          { from: startsOn, until: windowEndsOn, hours: SATURDAY_WINDOW }
        ]
      })
    await db
      .insertInto('league_schedule_setups')
      .values({
        league_id: leagueId,
        division_ids: [divisions.Current.Majors, divisions.Current.Minors],
        field_ids: park.fields
      })
      .execute()
    if (league !== 'Westside' && league !== 'Eastside') continue
    // Two Saturdays more than two weeks back, both in the current season.
    const saturdays = [addDays(startsOn, -23), addDays(startsOn, -16)]
    for (const [n, [home, away, homeScore, awayScore]] of FINALS.entries())
      ids[`${key}Game${n + 1}`] = await insertGame(
        db,
        {
          division: divisions.Current.Majors,
          home: teams.Majors[home],
          away: teams.Majors[away],
          date: saturdays[Math.floor(n / 2)],
          start: n % 2 === 0 ? '09:00' : '11:00',
          end: n % 2 === 0 ? '10:45' : '12:45',
          field: {
            id: park.fields[0],
            venue: `${league} Park ${nonce}`,
            size: RUN_SETTINGS.fieldSize
          },
          final: { home: homeScore, away: awayScore }
        },
        now
      )
  }
  return { world: WORLD, nonce, accounts, ids }
}
