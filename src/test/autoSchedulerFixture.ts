import { userIdOfGumbo } from '../common/userId'
import { MAIN_FIELD } from '../common/venues'
import { deviceSchedulerResponse } from './deviceSchedulerClient'
import { EXAMPLE_PARK } from './googlePlacesStub'
import { demoLocality, type GroupFixture, groupFixture } from './groupFixtures'

/** The division the scheduler builds: spring through July, on Eastern time. */
export const DIVISION_TIMEZONE = 'America/New_York'
export const DIVISION_STARTS_ON = '2027-03-01'
export const DIVISION_ENDS_ON = '2027-07-31'

/** G1: the upcoming game every before-and-after shot of a game shows. */
export const G1 = 'gam_autoSchedulerG1'
export const G1_START = '2027-04-10T14:00:00.000Z'
export const G1_END = '2027-04-10T16:00:00.000Z'

/** Where the fixture's places sit on the map. */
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

export interface AutoSchedulerFixture {
  f: GroupFixture
  /** Team ids by their short name, `Visitors` being the outside team. */
  teams: Record<string, string>
  /** The site administrator's fixture user. */
  siteAdmin: 105
  /** The outside team's admin. */
  outsideAdmin: 103
}

/**
 * The scheduler's world: leagueA's divisionA with seven participants (six the
 * league manages and one, the Visitors, that only competes), two more teams
 * that become exhibition teams, and G1. Everything here goes through tables
 * that exist on origin/master, so the same fixture runs on the base branch
 * for the before screenshots.
 */
export async function autoSchedulerFixture(
  webRoot?: string,
  options: {
    cityLookup?: Parameters<typeof groupFixture>[3]
    /**
     * The Google key for the venue and event maps, for a run that serves
     * Google's stub. Without it both maps keep the harness's empty key.
     */
    googleMapsApiKey?: string
  } = {}
): Promise<AutoSchedulerFixture> {
  const f = await groupFixture(
    webRoot,
    undefined,
    undefined,
    options.cityLookup,
    options.googleMapsApiKey == null
      ? {}
      : { googleMapsApiKey: options.googleMapsApiKey },
    { googleMapsApiKey: options.googleMapsApiKey }
  )
  try {
    return await seedTeamsAndGames(f)
  } catch (error) {
    await f.h.close()
    throw error
  }
}

async function seedTeamsAndGames(
  f: GroupFixture
): Promise<AutoSchedulerFixture> {
  for (const [id, name] of [
    [101, 'Demo League Admin'],
    [102, 'Demo Neighbour Admin'],
    [103, 'Demo Visitors Admin'],
    [105, 'Demo Site Admin']
  ] as const)
    await f.h.db
      .updateTable('users')
      .set({ display_name: name, first_name: 'Demo', last_name: name.slice(5) })
      .where('id', '=', userIdOfGumbo(id))
      .execute()
  await f.h.db
    .updateTable('divisions')
    .set({
      starts_on: DIVISION_STARTS_ON,
      ends_on: DIVISION_ENDS_ON,
      timezone: DIVISION_TIMEZONE
    })
    .where('id', '=', f.divisionA)
    .execute()
  // The Auto-Scheduler schedules only a league with a season.
  await f.h.db
    .insertInto('seasons')
    .values({
      id: 'szn_autoScheduler',
      league_id: f.leagueA,
      name: 'Spring',
      starts_on: DIVISION_STARTS_ON,
      ends_on: DIVISION_ENDS_ON,
      timezone: DIVISION_TIMEZONE
    })
    .execute()
  // The account harness's own team is also called Demo Hawks; rename it so
  // the fixture's lists hold one Hawks.
  await f.h.db
    .updateTable('teams')
    .set({ name: 'Demo Practice Squad' })
    .where('id', '=', 'tem_account')
    .execute()
  const teams: Record<string, string> = {
    Hawks: f.teamA,
    Visitors: f.standaloneTeam
  }
  for (const name of [...LEAGUE_MANAGED.slice(1), ...EXHIBITION]) {
    const response = await f.h.request(
      'POST',
      '/teams',
      {
        name: `Demo ${name}`,
        idempotencyKey: `autoScheduler-${name}`,
        locality: demoLocality,
        parent: { kind: 'division', id: f.divisionA }
      },
      101
    )
    if (response.status !== 201)
      throw new Error(`The ${name} fixture team could not be created`)
    teams[name] = ((await response.json()) as { id: string }).id
  }
  // Every team competes in divisionA. The Visitors keep their own management,
  // so the league has no authority over them.
  for (const id of Object.values(teams))
    await f.h.db
      .insertInto('division_teams')
      .values({ division_id: f.divisionA, team_id: id, active: true })
      .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
      .execute()
  await f.h.db
    .insertInto('games')
    .values({
      id: G1,
      home_team_id: teams.Owls,
      away_team_id: teams.Hawks,
      division_id: f.divisionA,
      start_at: new Date(G1_START),
      end_at: new Date(G1_END),
      timezone: DIVISION_TIMEZONE,
      venue: 'Demo Park',
      address: '100 Demo Avenue, Demo City',
      // Set here so the Info tab's map never geocodes over the network.
      latitude: DEMO_LATITUDE,
      longitude: DEMO_LONGITUDE,
      status: 'scheduled'
    })
    .execute()
  return { f, teams, siteAdmin: 105, outsideAdmin: 103 }
}

/**
 * Writes a division's stored zone directly, so it differs from the zone of
 * the fields it is scheduled on, as the UTC every new division holds does.
 */
export async function forceDivisionZone(
  fx: AutoSchedulerFixture,
  divisionId: string,
  timezone: string
): Promise<void> {
  await fx.f.h.db
    .updateTable('divisions')
    .set({ timezone })
    .where('id', '=', divisionId)
    .execute()
}

/** Calls the API as a fixture user and returns the parsed answer. */
export async function api<T = unknown>(
  fx: AutoSchedulerFixture,
  user: number,
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const response = await deviceSchedulerResponse(
    async (method, path, body) =>
      await fx.f.h.request(method, path, body, user),
    method,
    path,
    body
  )
  const text = await response.text()
  if (!response.ok)
    throw new Error(`${method} ${path} as ${user}: ${response.status} ${text}`)
  return (text === '' ? undefined : JSON.parse(text)) as T
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/** Field 1's weekly hours: weekday evenings and Saturdays. */
export const FIELD_ONE_HOURS = [
  { weekday: 1, start: '17:00', end: '21:00' },
  { weekday: 2, start: '17:00', end: '21:00' },
  { weekday: 3, start: '17:00', end: '21:00' },
  { weekday: 4, start: '17:00', end: '21:00' },
  { weekday: 5, start: '17:00', end: '21:00' },
  { weekday: 6, start: '08:00', end: '18:00' }
]

/** Example Park claimed by leagueA, its claim approved; returns its id. */
export async function seedClaimedPark(
  fx: AutoSchedulerFixture
): Promise<string> {
  const venue = await api<{ id: string }>(fx, 101, 'POST', '/venues', {
    placeId: 'example-park',
    leagueId: fx.f.leagueA
  })
  fx.f.advance(WEEK_MS)
  await api(fx, 101, 'GET', `/venues/${venue.id}`)
  return venue.id
}

/**
 * Field 1's own pin: 0.0012° north and 0.0009° east of Example Park's point,
 * so the field's point and the venue's differ.
 */
export const FIELD_ONE_PIN = {
  latitude: Number((EXAMPLE_PARK.location.latitude + 0.0012).toFixed(6)),
  longitude: Number((EXAMPLE_PARK.location.longitude + 0.0009).toFixed(6))
}

/**
 * Field 1 as E2 leaves it, made from the Main field the park was created
 * with, so the venue's one live field is Field 1, and Field 2 deleted;
 * returns Field 1's id.
 */
export async function seedFields(
  fx: AutoSchedulerFixture,
  venueId: string
): Promise<string> {
  const venue = await api<{ fields: Array<{ id: string; name: string }> }>(
    fx,
    101,
    'GET',
    `/venues/${venueId}`
  )
  const main = venue.fields.find(field => field.name === MAIN_FIELD)!
  const withOne = await api<{ fields: Array<{ id: string; name: string }> }>(
    fx,
    101,
    'PUT',
    `/venues/${venueId}/fields/${main.id}`,
    {
      name: 'Field 1',
      sizes: ['46/60', '50/70'],
      startsOn: '2026-10-01',
      endsOn: '2027-09-30',
      hours: FIELD_ONE_HOURS,
      pin: FIELD_ONE_PIN
    }
  )
  const withTwo = await api<{ fields: Array<{ id: string; name: string }> }>(
    fx,
    101,
    'POST',
    `/venues/${venueId}/fields`,
    { name: 'Field 2', sizes: ['50/70', '55/80'] }
  )
  const two = withTwo.fields.find(field => field.name === 'Field 2')!
  await api(fx, 101, 'DELETE', `/venues/${venueId}/fields/${two.id}`)
  return withOne.fields.find(field => field.name === 'Field 1')!.id
}

/** Harbor Field, a venue in the registry nobody has claimed. */
export const HARBOR_VENUE = 'ven_autoSchedulerHarbor'
/** Its one field, Harbor Diamond. */
export const HARBOR_DIAMOND = 'fld_autoSchedulerHarborDiamond'

/**
 * Puts the Google stub's Harbor Field in the registry as a venue nobody has
 * claimed, with one field, Harbor Diamond: 50/70, Saturdays 08:00–18:00,
 * open 2026-10-01 to 2027-09-30. An unclaimed venue has no owner to add its
 * fields through the API, so they are written directly, as a venue whose
 * last owner left would hold them. Returns the field's id.
 */
export async function seedHarborField(
  fx: AutoSchedulerFixture
): Promise<string> {
  await fx.f.h.db
    .insertInto('venues')
    .values({
      id: HARBOR_VENUE,
      google_place_id: 'harbor-field',
      name: 'Harbor Field',
      address: '1 Demo Way, Demo City',
      latitude: 40.05,
      longitude: -75.18,
      timezone: DIVISION_TIMEZONE
    })
    .execute()
  await fx.f.h.db
    .insertInto('venue_fields')
    .values({
      id: HARBOR_DIAMOND,
      venue_id: HARBOR_VENUE,
      name: 'Harbor Diamond',
      sizes: ['50/70'],
      starts_on: '2026-10-01',
      ends_on: '2027-09-30',
      hours: JSON.stringify([{ weekday: 6, start: '08:00', end: '18:00' }]),
      windows: JSON.stringify([
        {
          from: '0001-01-01',
          hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
        }
      ])
    })
    .execute()
  return HARBOR_DIAMOND
}

/** The state the full pass reaches just before a scenario. */
export async function seedThrough(
  fx: AutoSchedulerFixture,
  scenario: string
): Promise<{ venueId?: string; fieldId?: string; previewId?: string }> {
  const order = Number(scenario.slice(1))
  if (order < 2) return {}
  const venueId = await seedClaimedPark(fx)
  if (order < 3) return { venueId }
  const fieldId = await seedFields(fx, venueId)
  if (order < 5) return { venueId, fieldId }
  await seedGamesOnField(fx, venueId, fieldId)
  if (order < 7) return { venueId, fieldId }
  await seedSchedulingSetup(fx, fieldId)
  // E10 builds from E6's setup, with no preview of E7's in the way.
  if (order < 8 || order >= 10) return { venueId, fieldId }
  const preview = await api<{ id: string }>(
    fx,
    101,
    'POST',
    `/leagues/${fx.f.leagueA}/schedule-previews/preparations`,
    { supportsRunInput: true, mode: 'full', existing: 'workAround' }
  )
  if (order < 9) return { venueId, fieldId, previewId: preview.id }
  await api(fx, 101, 'POST', `/schedule-previews/${preview.id}/publications`, {
    option: 0,
    supportsScheduleSend: true
  })
  return { venueId, fieldId, previewId: preview.id }
}

/** divisionA's game windows as E6 sets them: a second period from June 1. */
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

/** divisionA's settings as E6 leaves them. */
export const DIVISION_A_SETTINGS = {
  fieldSize: '50/70',
  gameMinutes: 90,
  bufferMinutes: 10,
  regularGames: 4,
  exhibitionGames: 1,
  doubleheaders: 'ifNecessary',
  maxGamesOnWeekdays: 200,
  maxGamesOnWeekend: 200,
  preferGameOn: 'weekend',
  startsOn: DIVISION_STARTS_ON,
  endsOn: DIVISION_ENDS_ON,
  blackouts: [],
  windows: DIVISION_A_WINDOWS
}

/**
 * E6's state: the Otters and Herons flagged as exhibition teams, divisionA's
 * settings, and divisionA and Field 1 chosen for the run.
 */
export async function seedSchedulingSetup(
  fx: AutoSchedulerFixture,
  fieldId: string
): Promise<void> {
  for (const name of EXHIBITION)
    await api(
      fx,
      101,
      'PUT',
      `/divisions/${fx.f.divisionA}/memberships/${fx.teams[name]}`,
      { exhibition: true }
    )
  await api(fx, 101, 'PUT', `/divisions/${fx.f.divisionA}/schedule-settings`, {
    ...DIVISION_A_SETTINGS,
    fieldIds: [fieldId]
  })
  await api(fx, 101, 'PUT', `/leagues/${fx.f.leagueA}/schedule-setup`, {
    divisionIds: [fx.f.divisionA],
    fieldIds: [fieldId]
  })
}

/** The second game E4 books: noon on G1's Saturday, in the other size. */
export const SECOND_START = '2027-04-10T16:00:00.000Z'
export const SECOND_END = '2027-04-10T18:00:00.000Z'

/**
 * E4's state: a 30-minute size switch, G1 on Field 1 at 50/70, and a second
 * game right after it at 46/60.
 */
export async function seedGamesOnField(
  fx: AutoSchedulerFixture,
  venueId: string,
  fieldId: string
): Promise<string> {
  await api(fx, 101, 'PUT', `/venues/${venueId}`, { sizeSwitchMinutes: 30 })
  const g1 = await api<{ game: Record<string, unknown>; version: string }>(
    fx,
    101,
    'GET',
    `/games/${G1}/scheduling`
  )
  await api(fx, 101, 'POST', '/game-requests', {
    sender: { kind: 'team', id: fx.teams.Hawks },
    gameId: G1,
    expected: g1.version,
    game: { ...g1.game, fieldId, fieldSize: '50/70' },
    idempotencyKey: 'seed-g1-field'
  })
  return await bookSecondGame(fx, fieldId)
}

/** The second game, booked through the API as the division. */
export async function bookSecondGame(
  fx: AutoSchedulerFixture,
  fieldId: string
): Promise<string> {
  const sent = await api<{ gameId: string }>(
    fx,
    101,
    'POST',
    '/game-requests',
    {
      sender: { kind: 'division', id: fx.f.divisionA },
      game: {
        homeTeamId: fx.teams.Comets,
        awayTeamId: fx.teams.Bears,
        divisionId: fx.f.divisionA,
        startAt: SECOND_START,
        endAt: SECOND_END,
        timezone: DIVISION_TIMEZONE,
        venue: null,
        outsideTournament: null,
        status: 'scheduled',
        fieldId,
        fieldSize: '46/60'
      },
      idempotencyKey: 'seed-second-game'
    }
  )
  return sent.gameId
}
