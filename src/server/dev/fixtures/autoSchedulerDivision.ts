import { makeId } from '../../../common/ids'
import { WINDOW_PRACTICE } from '../../../common/practiceSettings'
import { MAIN_FIELD } from '../../../common/venues'
import { weeklyWindow } from '../../../common/windowPeriods'
import { refreshFieldWarnings } from '../../venues/fieldWarnings'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'
import { practiceCalendar, practiceStartsOn } from './practiceCalendar'
import { insertSeason } from './runLeagues'

/*
 * The world `auto-scheduler-division` (`runAutoSchedulerDivision`): the Division
 * Auto-Scheduler's league, once for each start state its end-to-end specs
 * begin from, each league independent of the others.
 *
 * THE CONTRACT the auto-scheduler specs read (`<stage>` is one of STAGES):
 *
 * - `base`:   the league, its Regular division with the seven participants
 *             (six it manages, and the Visitors, who only compete) and the
 *             Otters and Herons, its Playoffs division with no teams, and G1
 *             (Hawks at Owls, 2027-04-10 14:00–16:00 UTC, at "Demo Park").
 * - `park`:   + Example Park, claimed by the league and approved, with the
 *             sizeless Main field every new venue gets.
 * - `fields`: + that Main field made Field 1, as `seedFields` leaves it
 *             (46/60 and 50/70, open 2026-10-01 to 2027-09-30,
 *             FIELD_ONE_HOURS, FIELD_ONE_PIN), and Field 2 (50/70, 55/80)
 *             deleted.
 * - `games`:  + the venue's 30-minute size switch, G1 on Field 1 at 50/70, and
 *             the second game (Bears at Comets, 16:00–18:00 UTC the same day)
 *             on Field 1 at 46/60; their field warnings told as the server
 *             tells them.
 * - `setup`:  + the Otters and Herons flagged exhibition teams, the Regular
 *             division's DIVISION_A_SETTINGS with Field 1, and the league's setup
 *             (the Regular division and Field 1 chosen).
 *
 * - `practice`: + the North and South practice areas, six weeks of practice
 *             settings for both divisions and the interleague Visitors. The
 *             Hawks compete in the Playoffs and report to the Regular. The
 *             Hawks, Owls and neighbouring Pelicans have the same head coach.
 *             The Pelicans practice March 2 at 5 PM in America/New_York.
 *
 * No preview or published stage: a preview needs the scheduler engine, which
 * a seed must not depend on, so a scenario starting from one builds (and
 * publishes) it through the page.
 *
 * Manifest accounts: `<stage>Admin` (each league's admin, the legacy fixture
 * user 101), and, shared by every stage, `neighbourAdmin` (102, the
 * Neighbour League's admin), `outsideAdmin` (103, the Visitors' admin, in
 * every stage's division) and `siteAdmin` (105, a site administrator).
 *
 * Each league has one season, Spring, which its divisions are in: the
 * Auto-Scheduler schedules a season.
 *
 * Manifest ids: `<stage>League`, `<stage>Season`, `<stage>Division` (Regular), `<stage>Playoffs`,
 * `<stage>G1`, `<stage>Team<Name>` for each of TEAM_NAMES; where the stage
 * has them `<stage>Venue`, `<stage>Field` (Field 1), `<stage>FieldTwo` (the
 * deleted Field 2), `<stage>Second` (the second game); and, shared,
 * `neighbourLeague`, `neighbourSeason`, `harborVenue` and `harborDiamond` (Harbor Field, which
 * nobody has claimed, with its one field, as `seedHarborField` made it), and
 * `baysideVenue` and `baysideField` (Bayside Lot, which nobody has claimed,
 * with only its Main field).
 *
 * Names carry the nonce (see `names`): leagues `<Stage> League <nonce>`
 * (`Base League 1a2b3c4d`), the neighbour `Neighbour League <nonce>`,
 * divisions `Regular <nonce>` and `Playoffs <nonce>`, teams `<Name> <nonce>`
 * (`Hawks 1a2b3c4d`), venues `Example Park <nonce>`, `Harbor Field <nonce>`
 * and `Bayside Lot <nonce>`. Fields keep `Field 1`, `Field 2`,
 * `Harbor Diamond` and `Main field`.
 *
 * Deviation from the plan's first contract: each Example Park has its own
 * Google place id (`fixture:auto-scheduler-division:<stage>:<nonce>`), not the
 * stub's: a place id is unique in `venues`, and four stages (and every seed)
 * need their own park. The stack's Places stub (`e2e/core/placesStub.ts`)
 * knows no Example Park; a scenario that searches Google finds its "Neutral
 * Field" (place `e2e-venue`) instead.
 *
 * The constants below are copied from `src/test/autoSchedulerFixture.ts`,
 * which loads `groupFixtures` (and so a harness and chai), so nothing is
 * imported from it.
 */

export const WORLD = 'auto-scheduler-division'

/** The start states, in the order the legacy full pass reached them. */
export const STAGES = [
  'base',
  'park',
  'fields',
  'games',
  'setup',
  'practice'
] as const
export type Stage = (typeof STAGES)[number]

// Copied from src/test/autoSchedulerFixture.ts.
export const DIVISION_TIMEZONE = 'America/New_York'
/** Each league's one season. */
export const SEASON = 'Spring'
export const DIVISION_STARTS_ON = '2027-03-01'
export const DIVISION_ENDS_ON = '2027-07-31'
export const G1_START = '2027-04-10T14:00:00.000Z'
export const G1_END = '2027-04-10T16:00:00.000Z'
export const SECOND_START = '2027-04-10T16:00:00.000Z'
export const SECOND_END = '2027-04-10T18:00:00.000Z'
export const DEMO_LATITUDE = 40.01
export const DEMO_LONGITUDE = -75.21
export const LEAGUE_MANAGED = [
  'Hawks',
  'Owls',
  'Foxes',
  'Comets',
  'Bears',
  'Rockets'
] as const
export const EXHIBITION = ['Otters', 'Herons'] as const
export const TEAM_NAMES = [...LEAGUE_MANAGED, 'Visitors', ...EXHIBITION]

/** Copied from src/test/googlePlacesStub.ts's EXAMPLE_PARK. */
export const EXAMPLE_PARK = {
  address: '1 Example Way, Demo City',
  location: { latitude: 40.02, longitude: -75.22 }
}

// Copied from src/test/autoSchedulerFixture.ts.
export const FIELD_ONE_HOURS = [
  { weekday: 1, start: '17:00', end: '21:00' },
  { weekday: 2, start: '17:00', end: '21:00' },
  { weekday: 3, start: '17:00', end: '21:00' },
  { weekday: 4, start: '17:00', end: '21:00' },
  { weekday: 5, start: '17:00', end: '21:00' },
  { weekday: 6, start: '08:00', end: '18:00' }
]
export const FIELD_ONE_PIN = {
  latitude: Number((EXAMPLE_PARK.location.latitude + 0.0012).toFixed(6)),
  longitude: Number((EXAMPLE_PARK.location.longitude + 0.0009).toFixed(6))
}
export const DIVISION_A_WINDOWS = [
  {
    from: DIVISION_STARTS_ON,
    hours: [
      ...[1, 2, 3, 4, 5].map(weekday => ({
        weekday,
        start: '17:30',
        end: '21:00'
      })),
      { weekday: 6, start: '08:00', end: '18:00' }
    ]
  },
  {
    from: '2027-06-01',
    hours: [
      ...[1, 2, 3, 4, 5].map(weekday => ({
        weekday,
        start: '18:00',
        end: '21:00'
      })),
      { weekday: 6, start: '08:00', end: '18:00' }
    ]
  }
]
export const DIVISION_A_SETTINGS = {
  fieldSize: '50/70',
  gameMinutes: 90,
  bufferMinutes: 10,
  regularGames: 4,
  exhibitionGames: 1,
  doubleheaders: 'ifNecessary' as const,
  maxGamesOnWeekdays: 200,
  maxGamesOnWeekend: 200,
  preferGameOn: 'weekend' as const,
  startsOn: DIVISION_STARTS_ON,
  endsOn: DIVISION_ENDS_ON,
  blackouts: [] as string[],
  windows: DIVISION_A_WINDOWS
}

/** Harbor Field's one field: Saturdays 08:00–18:00 (`seedHarborField`). */
const HARBOR_HOURS = [{ weekday: 6, start: '08:00', end: '18:00' }]

/** The names a seed gives, from its nonce. */
export function names(nonce: string): {
  league: (stage: Stage) => string
  neighbour: string
  regular: string
  playoffs: string
  team: (name: string) => string
  park: string
  harbor: string
  bayside: string
} {
  return {
    league: stage =>
      `${stage[0].toUpperCase()}${stage.slice(1)} League ${nonce}`,
    neighbour: `Neighbour League ${nonce}`,
    regular: `Regular ${nonce}`,
    playoffs: `Playoffs ${nonce}`,
    team: name => `${name} ${nonce}`,
    park: `Example Park ${nonce}`,
    harbor: `Harbor Field ${nonce}`,
    bayside: `Bayside Lot ${nonce}`
  }
}

/** Invented people, with MLB players' names. */
const ADMINS: Record<Stage, Person> = {
  base: { first: 'Freddie', last: 'Freeman' },
  park: { first: 'Mookie', last: 'Betts' },
  fields: { first: 'Will', last: 'Smith' },
  games: { first: 'Max', last: 'Muncy' },
  setup: { first: 'Teoscar', last: 'Hernandez' },
  practice: { first: 'Manny', last: 'Machado' }
}

const DAY_MS = 86_400_000

type Db = WorldContext['db']

async function insertLeague(db: Db, name: string, now: Date): Promise<string> {
  const id = makeId('league')
  await db
    .insertInto('leagues')
    .values({
      id,
      name,
      short_name: null,
      locality: null,
      website: null,
      logo_path: null,
      logo_sha256: null,
      logo_source: null,
      logo_updated_at: null,
      notes: null,
      era_innings: null,
      fence_distance_ft: null,
      created_at: now,
      updated_at: now
    })
    .execute()
  return id
}

async function grantAdmin(
  db: Db,
  userId: string,
  scope: 'league' | 'division' | 'team',
  scopeId: string,
  now: Date
): Promise<void> {
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: userId,
      scope_type: scope,
      scope_id: scopeId,
      role: 'admin',
      granted_by: userId,
      granted_at: now
    })
    .execute()
}

async function insertDivision(
  db: Db,
  values: {
    league: string
    season: string
    name: string
    timezone: string
    startsOn: string
    endsOn: string
  },
  now: Date
): Promise<string> {
  const id = makeId('division')
  await db
    .insertInto('divisions')
    .values({
      id,
      league_id: values.league,
      season_id: values.season,
      dates_overridden: true,
      name: values.name,
      timezone: values.timezone,
      year: Number(values.startsOn.slice(0, 4)),
      term: null,
      starts_on: values.startsOn,
      ends_on: values.endsOn,
      age_group: null,
      logo_path: null,
      logo_sha256: null,
      logo_source: null,
      logo_updated_at: null,
      era_innings: null,
      fence_distance_ft: null,
      playing_time_rules: null,
      created_at: now,
      updated_at: now
    })
    .execute()
  return id
}

/** The legacy fixture's `demoLocality` (`src/test/groupFixtures.ts`), copied. */
const DEMO_LOCALITY = JSON.stringify({
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
})

/**
 * A team as the group-creation route makes it: under the division (so the
 * league manages it), or standalone, administered by its creator.
 */
async function insertTeam(
  db: Db,
  name: string,
  parent: { league: string; division: string } | null
): Promise<string> {
  const id = makeId('team')
  await db
    .insertInto('teams')
    .values({
      id,
      name,
      league_id: parent?.league ?? null,
      locality: DEMO_LOCALITY,
      short_name: null,
      merged_into: null,
      logo_path: null,
      logo_sha256: null,
      logo_source: null,
      logo_updated_at: null,
      primary_color: null,
      secondary_color: null,
      default_lineup: null,
      playing_time_rules: null,
      latitude: null,
      longitude: null,
      created_from: 'manual',
      kind: 'full'
    })
    .execute()
  if (parent != null)
    await db
      .insertInto('division_team_parents')
      .values({ team_id: id, division_id: parent.division })
      .execute()
  return id
}

interface Park {
  venue: string
  /** The Main field Example Park is made with, which `fields` makes Field 1. */
  field: string
}

/** A venue's sizeless Main field, as a venue made in the registry gets it. */
async function insertMainField(db: Db, venue: string): Promise<string> {
  const field = makeId('venueField')
  await db
    .insertInto('venue_fields')
    .values({ id: field, venue_id: venue, name: MAIN_FIELD, sizes: [] })
    .execute()
  return field
}

/** Example Park with its Main field, its claim by the league counting since now. */
async function insertPark(
  db: Db,
  stage: Stage,
  context: WorldContext,
  league: string,
  admin: FixtureAccount,
  now: Date
): Promise<Park> {
  const venue = makeId('venue')
  await db
    .insertInto('venues')
    .values({
      id: venue,
      google_place_id: `fixture:${WORLD}:${stage}:${context.nonce}`,
      name: names(context.nonce).park,
      address: EXAMPLE_PARK.address,
      latitude: EXAMPLE_PARK.location.latitude,
      longitude: EXAMPLE_PARK.location.longitude,
      timezone: DIVISION_TIMEZONE
    })
    .execute()
  await db
    .insertInto('venue_claims')
    .values({
      id: makeId('venueClaim'),
      venue_id: venue,
      league_id: league,
      kind: 'claim',
      requested_by: admin.userId,
      status: 'approved',
      // Requested a week ago and approved now, as a claim must be.
      requested_at: new Date(now.getTime() - 7 * DAY_MS),
      approves_at: now,
      decided_by: admin.userId,
      decided_at: now
    })
    .execute()
  return { venue, field: await insertMainField(db, venue) }
}

/**
 * Field 1 as `seedFields` leaves it, made from the park's Main field so it
 * keeps that row's id, and Field 2 deleted.
 */
async function insertFields(
  db: Db,
  park: Park,
  on: (date: string) => string,
  now: Date
): Promise<{ one: string; two: string }> {
  const one = park.field
  await db
    .updateTable('venue_fields')
    .set({
      name: 'Field 1',
      sizes: ['46/60', '50/70'],
      pin_latitude: FIELD_ONE_PIN.latitude,
      pin_longitude: FIELD_ONE_PIN.longitude,
      starts_on: on('2026-10-01'),
      ends_on: on('2027-09-30'),
      hours: JSON.stringify(FIELD_ONE_HOURS),
      windows: JSON.stringify(weeklyWindow(FIELD_ONE_HOURS)),
      blackouts: []
    })
    .where('id', '=', one)
    .execute()
  const two = makeId('venueField')
  await db
    .insertInto('venue_fields')
    .values({
      id: two,
      venue_id: park.venue,
      name: 'Field 2',
      sizes: ['50/70', '55/80'],
      blackouts: [],
      deleted_at: now
    })
    .execute()
  return { one, two }
}

/** One league in one start state, its ids under `<stage>` names. */
async function seedStage(
  context: WorldContext,
  stage: Stage,
  on: (date: string) => string,
  shared: { outsideAdmin: FixtureAccount },
  ids: Record<string, string>,
  accounts: Record<string, FixtureAccount>
): Promise<void> {
  const { db, nonce } = context
  const named = names(nonce)
  const now = new Date()
  const at = STAGES.indexOf(stage)
  const admin = await createAccount(
    context,
    WORLD,
    `${stage}Admin`,
    ADMINS[stage]
  )
  accounts[admin.role] = admin
  const league = await insertLeague(db, named.league(stage), now)
  await grantAdmin(db, admin.userId, 'league', league, now)
  const season = await insertSeason(db, league, {
    name: SEASON,
    startsOn: on(DIVISION_STARTS_ON),
    endsOn: on(DIVISION_ENDS_ON),
    timezone: DIVISION_TIMEZONE
  })
  const division = await insertDivision(
    db,
    {
      league,
      season,
      name: named.regular,
      timezone: DIVISION_TIMEZONE,
      startsOn: on(DIVISION_STARTS_ON),
      endsOn: on(DIVISION_ENDS_ON)
    },
    now
  )
  const playoffs = await insertDivision(
    db,
    {
      league,
      season,
      name: named.playoffs,
      timezone: 'UTC',
      startsOn: on('2027-03-01'),
      endsOn: on('2027-05-31')
    },
    now
  )
  // The legacy fixture granted these directly, as existing affiliations.
  await grantAdmin(db, admin.userId, 'division', division, now)
  await grantAdmin(db, admin.userId, 'division', playoffs, now)
  const teams: Record<string, string> = {}
  for (const name of TEAM_NAMES) {
    const managed = name !== 'Visitors'
    teams[name] = await insertTeam(
      db,
      named.team(name),
      managed ? { league, division } : null
    )
    // Every team competes in the Regular division.
    await db
      .insertInto('division_teams')
      .values({ division_id: division, team_id: teams[name], active: true })
      .execute()
  }
  await grantAdmin(db, admin.userId, 'team', teams.Hawks, now)
  await grantAdmin(db, shared.outsideAdmin.userId, 'team', teams.Visitors, now)
  const g1 = makeId('game')
  await db
    .insertInto('games')
    .values({
      id: g1,
      home_team_id: teams.Owls,
      away_team_id: teams.Hawks,
      division_id: division,
      start_at: new Date(on(G1_START)),
      end_at: new Date(on(G1_END)),
      timezone: DIVISION_TIMEZONE,
      venue: 'Demo Park',
      address: '100 Demo Avenue, Demo City',
      // Set here so the Info tab's map never geocodes over the network.
      latitude: DEMO_LATITUDE,
      longitude: DEMO_LONGITUDE,
      status: 'scheduled',
      home_score: null,
      away_score: null,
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
  ids[`${stage}League`] = league
  ids[`${stage}Season`] = season
  ids[`${stage}Division`] = division
  ids[`${stage}Playoffs`] = playoffs
  ids[`${stage}G1`] = g1
  for (const [name, id] of Object.entries(teams))
    ids[`${stage}Team${name}`] = id
  if (at < STAGES.indexOf('park')) return
  const park = await insertPark(db, stage, context, league, admin, now)
  ids[`${stage}Venue`] = park.venue
  if (at < STAGES.indexOf('fields')) return
  const fields = await insertFields(db, park, on, now)
  ids[`${stage}Field`] = fields.one
  ids[`${stage}FieldTwo`] = fields.two
  if (at < STAGES.indexOf('games')) return
  ids[`${stage}Second`] = await insertGamesOnField(
    db,
    { venue: park.venue, field: fields.one, division, g1, teams },
    on,
    now
  )
  if (at < STAGES.indexOf('setup')) return
  await insertSetup(db, { league, division, field: fields.one, teams }, on)
}

/**
 * `seedGamesOnField`'s state: a 30-minute size switch, G1 on Field 1 at
 * 50/70 (its venue, address and point the field's, as a game request with a
 * field writes them), and the second game right after it at 46/60. The
 * warnings the two games raise are told to both teams' staff, as the
 * requests that booked them would.
 */
async function insertGamesOnField(
  db: Db,
  at: {
    venue: string
    field: string
    division: string
    g1: string
    teams: Record<string, string>
  },
  on: (date: string) => string,
  now: Date
): Promise<string> {
  await db
    .updateTable('venues')
    .set({ size_switch_minutes: 30 })
    .where('id', '=', at.venue)
    .execute()
  const venue = await db
    .selectFrom('venues')
    .select(['name', 'address'])
    .where('id', '=', at.venue)
    .executeTakeFirstOrThrow()
  const onField = {
    venue: venue.name,
    address: venue.address,
    latitude: FIELD_ONE_PIN.latitude,
    longitude: FIELD_ONE_PIN.longitude,
    field_id: at.field
  }
  await db
    .updateTable('games')
    .set({ ...onField, field_size: '50/70' })
    .where('id', '=', at.g1)
    .execute()
  const second = makeId('game')
  await db
    .insertInto('games')
    .values({
      id: second,
      home_team_id: at.teams.Comets,
      away_team_id: at.teams.Bears,
      division_id: at.division,
      start_at: new Date(on(SECOND_START)),
      end_at: new Date(on(SECOND_END)),
      timezone: DIVISION_TIMEZONE,
      ...onField,
      field_size: '46/60',
      status: 'scheduled',
      home_score: null,
      away_score: null,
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
  await refreshFieldWarnings(db, [at.field])
  return second
}

/**
 * `seedSchedulingSetup`'s state: the Otters and Herons flagged exhibition
 * teams, the Regular division's settings on Field 1, and the league's setup.
 */
async function insertSetup(
  db: Db,
  at: {
    league: string
    division: string
    field: string
    teams: Record<string, string>
  },
  on: (date: string) => string
): Promise<void> {
  for (const name of EXHIBITION)
    await db
      .insertInto('division_team_flags')
      .values({
        division_id: at.division,
        team_id: at.teams[name],
        exhibition: true
      })
      .execute()
  const settings = DIVISION_A_SETTINGS
  await db
    .insertInto('division_schedule_settings')
    .values({
      division_id: at.division,
      field_ids: [at.field],
      field_size: settings.fieldSize,
      game_minutes: settings.gameMinutes,
      buffer_minutes: settings.bufferMinutes,
      regular_games: settings.regularGames,
      exhibition_games: settings.exhibitionGames,
      doubleheaders: settings.doubleheaders,
      max_games_on_weekdays: settings.maxGamesOnWeekdays,
      max_games_on_weekend: settings.maxGamesOnWeekend,
      prefer_game_on: settings.preferGameOn,
      starts_on: on(settings.startsOn),
      ends_on: on(settings.endsOn),
      blackouts: settings.blackouts,
      windows: JSON.stringify(
        settings.windows.map(w => ({ ...w, from: on(w.from) }))
      )
    })
    .execute()
  await db
    .insertInto('league_schedule_setups')
    .values({
      league_id: at.league,
      division_ids: [at.division],
      field_ids: [at.field]
    })
    .execute()
}

/**
 * Harbor Field as `seedHarborField` makes it: in the registry, claimed by
 * nobody, with Harbor Diamond (50/70, Saturdays 08:00–18:00, open
 * 2026-10-01 to 2027-09-30), written directly as a venue whose last owner
 * left would hold it.
 */
async function insertHarbor(
  db: Db,
  nonce: string
): Promise<{ venue: string; diamond: string }> {
  const venue = makeId('venue')
  await db
    .insertInto('venues')
    .values({
      id: venue,
      google_place_id: `fixture:${WORLD}:harbor:${nonce}`,
      name: names(nonce).harbor,
      address: '1 Demo Way, Demo City',
      latitude: 40.05,
      longitude: -75.18,
      timezone: DIVISION_TIMEZONE
    })
    .execute()
  const diamond = makeId('venueField')
  await db
    .insertInto('venue_fields')
    .values({
      id: diamond,
      venue_id: venue,
      name: 'Harbor Diamond',
      sizes: ['50/70'],
      starts_on: '2026-10-01',
      ends_on: '2027-09-30',
      hours: JSON.stringify(HARBOR_HOURS),
      windows: JSON.stringify(weeklyWindow(HARBOR_HOURS)),
      blackouts: []
    })
    .execute()
  return { venue, diamond }
}

/**
 * Bayside Lot: in the registry, claimed by nobody, with only the Main field
 * a venue is made with.
 */
async function insertBayside(
  db: Db,
  nonce: string
): Promise<{ venue: string; field: string }> {
  const venue = makeId('venue')
  await db
    .insertInto('venues')
    .values({
      id: venue,
      google_place_id: `fixture:${WORLD}:bayside:${nonce}`,
      name: names(nonce).bayside,
      address: '2 Demo Way, Demo City',
      latitude: 40.04,
      longitude: -75.19,
      timezone: DIVISION_TIMEZONE
    })
    .execute()
  return { venue, field: await insertMainField(db, venue) }
}

/** A separate seeded league keeps the original field and game scenarios independent. */
async function seedPracticeCalendar(
  context: WorldContext,
  on: (date: string) => string,
  ids: Record<string, string>,
  accounts: Record<string, FixtureAccount>
): Promise<void> {
  const { db, nonce } = context
  const now = new Date()
  const regular = ids.practiceDivision
  const playoffs = ids.practicePlayoffs
  const league = ids.practiceLeague
  const neighbour = ids.neighbourLeague
  const otherDivision = await insertDivision(
    db,
    {
      league: neighbour,
      season: ids.neighbourSeason,
      name: `Neighbour Spring ${nonce}`,
      timezone: DIVISION_TIMEZONE,
      startsOn: on('2027-02-01'),
      endsOn: on('2027-05-31')
    },
    now
  )
  ids.practiceNeighbourDivision = otherDivision
  const outside = await insertTeam(db, `Pelicans ${nonce}`, {
    league: neighbour,
    division: otherDivision
  })
  ids.practiceOtherCoachTeam = outside
  const visitor = ids.practiceTeamVisitors
  await db
    .updateTable('teams')
    .set({ league_id: neighbour })
    .where('id', '=', visitor)
    .execute()
  await db
    .insertInto('division_team_parents')
    .values({ team_id: visitor, division_id: otherDivision })
    .execute()
  await db
    .insertInto('division_teams')
    .values(
      [outside, visitor].map(teamId => ({
        team_id: teamId,
        division_id: otherDivision,
        active: true
      }))
    )
    .execute()
  for (const name of ['Kestrels', 'Terns']) {
    const team = await insertTeam(db, `${name} ${nonce}`, {
      league,
      division: playoffs
    })
    ids['practiceTeam' + name] = team
    await db
      .insertInto('division_teams')
      .values({ team_id: team, division_id: playoffs, active: true })
      .execute()
  }
  // A team competes in one division of a season: the Hawks in the Playoffs,
  // still reporting to the Regular division, which schedules them too.
  await db
    .deleteFrom('division_teams')
    .where('team_id', '=', ids.practiceTeamHawks)
    .where('division_id', '=', regular)
    .execute()
  await db
    .insertInto('division_teams')
    .values({
      team_id: ids.practiceTeamHawks,
      division_id: playoffs,
      active: true
    })
    .execute()
  const coach = accounts.practiceAdmin.userId
  await db
    .insertInto('scope_roles')
    .values(
      [ids.practiceTeamHawks, ids.practiceTeamOwls, outside].map(scopeId => ({
        id: makeId('scopeRole'),
        user_id: coach,
        scope_type: 'team' as const,
        scope_id: scopeId,
        role: 'coach' as const,
        is_head_coach: true,
        granted_by: coach,
        granted_at: now
      }))
    )
    .execute()
  const awayPractice = makeId('teamEvent')
  ids.practiceOtherCoachEvent = awayPractice
  await db
    .insertInto('team_events')
    .values({
      id: awayPractice,
      team_id: outside,
      title: 'Tuesday practice',
      event_type: 'practice',
      start_at: new Date(on('2027-03-02T22:00:00Z')),
      end_at: new Date(on('2027-03-02T23:30:00Z')),
      timezone: DIVISION_TIMEZONE,
      venue: 'Neighbour grounds',
      status: 'scheduled'
    })
    .execute()
  const played = makeId('game')
  ids.practicePlayed = played
  await db
    .insertInto('games')
    .values({
      id: played,
      home_team_id: ids.practiceTeamBears,
      away_team_id: ids.practiceTeamComets,
      division_id: regular,
      start_at: new Date(on('2027-04-25T15:00:00Z')),
      end_at: new Date(on('2027-04-25T17:00:00Z')),
      timezone: DIVISION_TIMEZONE,
      status: 'final',
      home_score: 4,
      away_score: 2
    })
    .execute()
  await db
    .insertInto('umpire_assignments')
    .values({
      game_id: ids.practiceG1,
      slot: 'plate:1',
      user_id: accounts.practiceAdmin.userId,
      assigned_by: accounts.practiceAdmin.userId
    })
    .execute()
  const practiceFields: string[] = []
  const hours = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
    weekday,
    start: '08:00',
    end: '21:00'
  }))
  for (const name of ['North practice area', 'South practice area']) {
    const field = makeId('venueField')
    practiceFields.push(field)
    await db
      .insertInto('venue_fields')
      .values({
        id: field,
        venue_id: ids.practiceVenue,
        name,
        sizes: [],
        hours: JSON.stringify(hours),
        windows: JSON.stringify(weeklyWindow(hours))
      })
      .execute()
  }
  ids.practiceNorth = practiceFields[0]
  ids.practiceSouth = practiceFields[1]
  const block = {
    from: on('2027-03-01'),
    until: on('2027-04-11'),
    hours: hours.map(h => ({
      ...h,
      start: h.weekday === 6 || h.weekday === 0 ? '08:00' : '16:00',
      end: h.weekday === 6 || h.weekday === 0 ? '13:00' : '19:00'
    })),
    weekdayPractices: 1,
    weekendPractices: 1,
    ...WINDOW_PRACTICE
  }
  const blackouts = [
    '2027-03-29',
    '2027-03-30',
    '2027-03-31',
    '2027-04-01',
    '2027-04-02',
    '2027-04-03',
    '2027-04-04'
  ].map(on)
  await db
    .insertInto('division_practice_settings')
    .values(
      [regular, playoffs].map(divisionId => ({
        division_id: divisionId,
        field_ids: practiceFields,
        blocks: JSON.stringify([block]),
        blackouts
      }))
    )
    .execute()
}

export async function runAutoSchedulerDivision(
  context: WorldContext,
  now = new Date()
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const startsOn = practiceStartsOn(now)
  const on = practiceCalendar(startsOn)
  const accounts: Record<string, FixtureAccount> = {}
  const ids: Record<string, string> = {}
  const neighbourAdmin = await createAccount(context, WORLD, 'neighbourAdmin', {
    first: 'Freddie',
    last: 'Freeman'
  })
  const outsideAdmin = await createAccount(context, WORLD, 'outsideAdmin', {
    first: 'Mike',
    last: 'Trout'
  })
  const siteAdmin = await createAccount(
    context,
    WORLD,
    'siteAdmin',
    { first: 'Yordan', last: 'Alvarez' },
    { isAdmin: true }
  )
  Object.assign(accounts, { neighbourAdmin, outsideAdmin, siteAdmin })
  const neighbour = await insertLeague(db, names(nonce).neighbour, now)
  await grantAdmin(db, neighbourAdmin.userId, 'league', neighbour, now)
  ids.neighbourLeague = neighbour
  ids.neighbourSeason = await insertSeason(db, neighbour, {
    name: SEASON,
    startsOn: on('2027-02-01'),
    endsOn: on('2027-05-31'),
    timezone: DIVISION_TIMEZONE
  })
  const harbor = await insertHarbor(db, nonce)
  ids.harborVenue = harbor.venue
  ids.harborDiamond = harbor.diamond
  const bayside = await insertBayside(db, nonce)
  ids.baysideVenue = bayside.venue
  ids.baysideField = bayside.field
  for (const stage of STAGES)
    await seedStage(
      context,
      stage,
      stage === 'practice' ? on : date => date,
      { outsideAdmin },
      ids,
      accounts
    )
  await seedPracticeCalendar(context, on, ids, accounts)
  return { world: WORLD, nonce, accounts, ids, practiceStartsOn: startsOn }
}
