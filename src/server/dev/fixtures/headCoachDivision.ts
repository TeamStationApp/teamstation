import { makeId } from '../../../common/ids'
import type { Locality } from '../../../common/locality'
import { asFieldChanges } from '../../../common/venues'
import { weeklyWindow } from '../../../common/windowPeriods'
import type { Actor } from '../../auth/sessions'
import { createGroup } from '../../groups/createGroup'
import type { MediaContext } from '../../media/mediaContext'
import { createField } from '../../venues/venues'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'
import { insertSeason } from './runLeagues'

/**
 * The head coach's league division, as `src/test/autoSchedulerFixture.ts`
 * (`autoSchedulerFixture` and `seedThrough(fx, 'E7')`) and the legacy head
 * coach check built it on `src/test/groupFixtures.ts`. Those producers start
 * an in-process server and import the test harness, so this world writes
 * what they wrote, with their values, through the server's own creation
 * functions and the tables they fill.
 *
 * Every group's name ends in the world's nonce (`Demo Hawks 1a2b3c4d`, in
 * `ids.<key>Name`), so a scenario finds its own on a stack that holds many.
 *
 * Accounts (legacy fixture user in brackets):
 * - `admin` [101]: administers Demo League A, its Demo Regular division and Demo
 *   Hawks, and the six league teams; the one who signs in.
 * - `outsideAdmin` [102]: administers Demo League B, its Demo Tournament
 *   division and that division's Demo Eagles and Demo Rivals: the other league.
 * - `visitorsAdmin` [103]: administers Demo Visitors, a standalone team that
 *   competes in Demo Regular.
 * - `headCoach` [104]: a player on Demo Hawks with a Yes for G1, and the
 *   designated head coach of Demo Eagles, outside the league. Not Demo Hawks'
 *   head coach: a scenario makes him that.
 * - `replacement` [106]: a non-playing member of Demo Hawks.
 *
 * Ids: `leagueA`, `seasonA` (its one season), `divisionA`, `teamA` (Demo Hawks), the other participants
 * `owls`, `foxes`, `comets`, `bears`, `rockets`, `visitors`, the exhibition
 * teams `otters`, `herons`; `leagueB`, `divisionB`, `teamB` (Demo Eagles),
 * `rivals`; `venue` (Example Park, claimed by Demo League A), `field` (its
 * Field 1), `harborVenue`, `harborField` (Harbor Diamond, unclaimed); `g1`
 * (Demo Owls against Demo Hawks, 2027-04-10 14:00 UTC on Field 1 at 50/70),
 * `secondGame` (Demo Comets against Demo Bears right after it at 46/60).
 * Demo Regular runs 2027-03-01 to 2027-07-31 on Eastern time with E6's
 * settings, and the league's setup chooses it and both fields with
 * "Avoid manager/head coach double bookings" on.
 */

const WORLD = 'head-coach-division'

/** The division the scheduler builds: spring through July, on Eastern time. */
const DIVISION_TIMEZONE = 'America/New_York'
const DIVISION_STARTS_ON = '2027-03-01'
const DIVISION_ENDS_ON = '2027-07-31'

/** G1, and the second game E4 books right after it. */
const G1_START = '2027-04-10T14:00:00.000Z'
const G1_END = '2027-04-10T16:00:00.000Z'
const SECOND_START = '2027-04-10T16:00:00.000Z'
const SECOND_END = '2027-04-10T18:00:00.000Z'

const DEMO_POINT = { latitude: 40.01, longitude: -75.21 }
const EXAMPLE_PARK = {
  name: 'Example Park',
  address: '1 Example Way, Demo City',
  location: { latitude: 40.02, longitude: -75.22 }
}

/** Field 1's weekly hours: weekday evenings and Saturdays. */
const FIELD_ONE_HOURS = [
  { weekday: 1, start: '17:00', end: '21:00' },
  { weekday: 2, start: '17:00', end: '21:00' },
  { weekday: 3, start: '17:00', end: '21:00' },
  { weekday: 4, start: '17:00', end: '21:00' },
  { weekday: 5, start: '17:00', end: '21:00' },
  { weekday: 6, start: '08:00', end: '18:00' }
]

/** Field 1's own pin, a little north and east of the park's point. */
const FIELD_ONE_PIN = {
  latitude: Number((EXAMPLE_PARK.location.latitude + 0.0012).toFixed(6)),
  longitude: Number((EXAMPLE_PARK.location.longitude + 0.0009).toFixed(6))
}

const HARBOR_HOURS = [{ weekday: 6, start: '08:00', end: '18:00' }]

/** Demo Regular's game windows as E6 sets them: a second period from June 1. */
const DIVISION_A_WINDOWS = [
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

/** The six teams the league manages, Demo Hawks first, then the two exhibition teams. */
const LEAGUE_MANAGED = ['Hawks', 'Owls', 'Foxes', 'Comets', 'Bears', 'Rockets']
const EXHIBITION = ['Otters', 'Herons']

const LOCALITY: Locality = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}

/** No group or field here has a picture, so nothing reads the media settings. */
const NO_MEDIA = {
  mediaRoot: '',
  ffmpegPath: '',
  mediaSecret: '',
  publicUrl: '',
  space: {}
} as unknown as MediaContext

const PEOPLE = {
  admin: { first: 'Babe', last: 'Ruth' },
  outsideAdmin: { first: 'Lou', last: 'Gehrig' },
  visitorsAdmin: { first: 'Mike', last: 'Trout' },
  headCoach: { first: 'Ichiro', last: 'Suzuki' },
  replacement: { first: 'Tim', last: 'Raines' }
}

const DAY_MS = 24 * 60 * 60 * 1000

export async function runHeadCoachDivision(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, WORLD, role, person)
  const { admin, outsideAdmin, visitorsAdmin, headCoach, replacement } =
    accounts
  const actorOf = (account: FixtureAccount): Actor => ({
    userId: account.userId,
    isAdmin: false,
    scopes: []
  })
  const ids: Record<string, string> = {}
  let key = 0
  const group = async (
    name: string,
    by: FixtureAccount,
    kind: 'league' | 'division' | 'team',
    label: string,
    parent?: { kind: 'league' | 'division'; id: string }
  ): Promise<string> => {
    const shown = `${label} ${nonce}`
    const { id } = await createGroup(
      db,
      actorOf(by),
      {
        kind,
        name: shown,
        idempotencyKey: `${WORLD}-${nonce}-${++key}`,
        locality: LOCALITY,
        startsOn: DIVISION_STARTS_ON,
        endsOn: DIVISION_ENDS_ON,
        timezone: kind === 'division' ? DIVISION_TIMEZONE : 'UTC',
        ...(parent == null ? {} : { parent })
      },
      NO_MEDIA
    )
    // The legacy fixture's people administer what they made directly.
    if (parent != null)
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: by.userId,
          scope_type: kind,
          scope_id: id,
          role: 'admin',
          granted_by: by.userId
        })
        .onConflict(oc =>
          oc.columns(['user_id', 'scope_type', 'scope_id', 'role']).doNothing()
        )
        .execute()
    ids[name] = id
    ids[`${name}Name`] = shown
    return id
  }

  const leagueA = await group('leagueA', admin, 'league', 'Demo League A')
  const divisionA = await group(
    'divisionA',
    admin,
    'division',
    'Demo Regular',
    {
      kind: 'league',
      id: leagueA
    }
  )
  // The Auto-Scheduler schedules a season of the league.
  ids.seasonA = await insertSeason(db, leagueA, {
    name: 'Spring',
    startsOn: DIVISION_STARTS_ON,
    endsOn: DIVISION_ENDS_ON,
    timezone: DIVISION_TIMEZONE
  })
  await db
    .updateTable('divisions')
    .set({ season_id: ids.seasonA })
    .where('id', '=', divisionA)
    .execute()
  const teams: string[] = []
  for (const name of [...LEAGUE_MANAGED, ...EXHIBITION])
    teams.push(
      await group(
        name === 'Hawks' ? 'teamA' : name.toLowerCase(),
        admin,
        'team',
        `Demo ${name}`,
        { kind: 'division', id: divisionA }
      )
    )
  const visitors = await group(
    'visitors',
    visitorsAdmin,
    'team',
    'Demo Visitors'
  )
  teams.push(visitors)
  const leagueB = await group(
    'leagueB',
    outsideAdmin,
    'league',
    'Demo League B'
  )
  const divisionB = await group(
    'divisionB',
    outsideAdmin,
    'division',
    'Demo Tournament',
    { kind: 'league', id: leagueB }
  )
  const teamB = await group('teamB', outsideAdmin, 'team', 'Demo Eagles', {
    kind: 'division',
    id: divisionB
  })
  const rivals = await group('rivals', outsideAdmin, 'team', 'Demo Rivals', {
    kind: 'division',
    id: divisionB
  })

  // Every team competes in Demo Regular; the Visitors keep their own
  // management, so the league has no authority over them. The outside
  // league's two teams compete in Demo Tournament.
  for (const [division, members] of [
    [divisionA, teams],
    [divisionB, [teamB, rivals]]
  ] as const)
    for (const team of members)
      await db
        .insertInto('division_teams')
        .values({ division_id: division, team_id: team, active: true })
        .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
        .execute()
  for (const name of EXHIBITION)
    await db
      .insertInto('division_team_flags')
      .values({
        division_id: divisionA,
        team_id: ids[name.toLowerCase()],
        exhibition: true
      })
      .execute()

  // Example Park, claimed by Demo League A a week ago, with Field 1.
  const now = Date.now()
  const venue = makeId('venue')
  await db
    .insertInto('venues')
    .values({
      id: venue,
      google_place_id: `fixture:${WORLD}:${nonce}:example-park`,
      name: `${EXAMPLE_PARK.name} ${nonce}`,
      address: EXAMPLE_PARK.address,
      latitude: EXAMPLE_PARK.location.latitude,
      longitude: EXAMPLE_PARK.location.longitude,
      timezone: DIVISION_TIMEZONE,
      size_switch_minutes: 30
    })
    .execute()
  await db
    .insertInto('venue_claims')
    .values({
      id: makeId('venueClaim'),
      venue_id: venue,
      league_id: leagueA,
      kind: 'claim',
      requested_by: admin.userId,
      status: 'approved',
      requested_at: new Date(now - 8 * DAY_MS),
      approves_at: new Date(now - DAY_MS),
      decided_by: admin.userId,
      decided_at: new Date(now - DAY_MS)
    })
    .execute()
  const detail = await createField(
    db,
    actorOf(admin),
    venue,
    asFieldChanges(
      {
        name: 'Field 1',
        sizes: ['46/60', '50/70'],
        startsOn: '2026-10-01',
        endsOn: '2027-09-30',
        hours: FIELD_ONE_HOURS,
        pin: FIELD_ONE_PIN
      },
      true
    ),
    { media: NO_MEDIA, map: { tileUrl: '' } }
  )
  const field = detail.fields.find(row => row.name === 'Field 1')
  if (field == null) throw new Error(`${WORLD}: Field 1 was not created`)

  // Harbor Field: a registry venue nobody has claimed, with one field, as a
  // venue whose last owner left holds it.
  const harborVenue = makeId('venue')
  const harborField = makeId('venueField')
  await db
    .insertInto('venues')
    .values({
      id: harborVenue,
      google_place_id: `fixture:${WORLD}:${nonce}:harbor-field`,
      name: `Harbor Field ${nonce}`,
      address: '1 Demo Way, Demo City',
      latitude: 40.05,
      longitude: -75.18,
      timezone: DIVISION_TIMEZONE
    })
    .execute()
  await db
    .insertInto('venue_fields')
    .values({
      id: harborField,
      venue_id: harborVenue,
      name: 'Harbor Diamond',
      sizes: ['50/70'],
      starts_on: '2026-10-01',
      ends_on: '2027-09-30',
      hours: JSON.stringify(HARBOR_HOURS),
      windows: JSON.stringify(weeklyWindow(HARBOR_HOURS))
    })
    .execute()
  const fieldIds = [field.id, harborField]

  // G1 on Field 1 at 50/70, and the second game right after it at 46/60.
  const g1 = makeId('game')
  const secondGame = makeId('game')
  await db
    .insertInto('games')
    .values([
      {
        id: g1,
        home_team_id: ids.owls,
        away_team_id: ids.teamA,
        division_id: divisionA,
        start_at: new Date(G1_START),
        end_at: new Date(G1_END),
        timezone: DIVISION_TIMEZONE,
        venue: 'Demo Park',
        address: '100 Demo Avenue, Demo City',
        // Set here so the Info tab's map never geocodes over the network.
        latitude: DEMO_POINT.latitude,
        longitude: DEMO_POINT.longitude,
        status: 'scheduled',
        field_id: field.id,
        field_size: '50/70'
      },
      {
        id: secondGame,
        home_team_id: ids.comets,
        away_team_id: ids.bears,
        division_id: divisionA,
        start_at: new Date(SECOND_START),
        end_at: new Date(SECOND_END),
        timezone: DIVISION_TIMEZONE,
        venue: null,
        status: 'scheduled',
        field_id: field.id,
        field_size: '46/60'
      }
    ])
    .execute()

  // E6's settings and the league's setup: Demo Regular on both fields.
  await db
    .insertInto('division_schedule_settings')
    .values({
      division_id: divisionA,
      field_ids: fieldIds,
      field_size: '50/70',
      game_minutes: 90,
      buffer_minutes: 10,
      regular_games: 4,
      exhibition_games: 1,
      doubleheaders: 'ifNecessary',
      max_games_on_weekdays: 200,
      max_games_on_weekend: 200,
      prefer_game_on: 'weekend',
      starts_on: DIVISION_STARTS_ON,
      ends_on: DIVISION_ENDS_ON,
      blackouts: [],
      windows: JSON.stringify(DIVISION_A_WINDOWS)
    })
    .execute()
  await db
    .insertInto('league_schedule_setups')
    .values({
      league_id: leagueA,
      avoid_head_coach_conflicts: true,
      division_ids: [divisionA],
      field_ids: fieldIds
    })
    .execute()

  // Demo Hawks' two members, the first with a Yes for G1, and the first as
  // the head coach of a team outside the league.
  for (const member of [headCoach, replacement])
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        team_id: ids.teamA,
        user_id: member.userId,
        role: 'member',
        is_player: member === headCoach
      })
      .execute()
  await db
    .insertInto('game_rsvps')
    .values({ event_id: g1, user_id: headCoach.userId, response: 'yes' })
    .execute()
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: headCoach.userId,
      scope_type: 'team',
      scope_id: teamB,
      role: 'coach',
      is_head_coach: true,
      granted_by: outsideAdmin.userId
    })
    .execute()

  return {
    world: WORLD,
    nonce,
    accounts,
    ids: {
      ...ids,
      venue,
      field: field.id,
      harborVenue,
      harborField,
      g1,
      secondGame,
      divisionTimezone: DIVISION_TIMEZONE
    }
  }
}
