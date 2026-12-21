import { addDays } from '../../../common/calendarDates'
import { makeId } from '../../../common/ids'
import type { WeekdayHours } from '../../../common/weeklyHours'
import { wallInstant } from '../../../common/weeklyHours'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'
import {
  FIELD_HOURS,
  insertDivision,
  insertGame,
  insertGameSettings,
  insertLeague,
  insertLeagueFieldTimes,
  insertSeason,
  insertTeam,
  insertVenue,
  SATURDAY_WINDOW,
  TIMEZONE,
  windowStartsOn
} from './runLeagues'

/*
 * The world `pilot-practices` (`runPilotPractices`): one league of forty
 * teams, for practice and game builds with real load, and a second league
 * that owns one of its fields.
 *
 * - `admin` administers Pilot League `<nonce>`, whose season Spring
 *   holds Juniors, Majors, AAA, AA and A, each with 8 teams (`<Division>
 *   <n>`, n 1–8).
 * - Fields: Lent1 and Lent2 at Lent Park `<nonce>`, which Westside Owners
 *   `<nonce>` claims and Pilot League adds to its setup; F1 and F2 at Pilot
 *   Park `<nonce>`, which Pilot League claims. Every field is 46/60, open
 *   weekdays 5–9 PM and Saturdays 9 AM–5 PM, and Pilot League keeps
 *   those times as its league field times on all four.
 * - Practices: each division's settings use the four fields, 60-minute
 *   practices any two teams may share, and one date window of 12 weeks from
 *   `windowStartsOn` (a Monday at least a week away), weekdays 5–9 PM, 2
 *   weekday practices a team a week: 40 × 2 × 12 = 960 wanted practices.
 * - Games: each division's settings ask 12 regular games at 46/60, 90
 *   minutes with 15 between, one Saturday 9 AM–5 PM game window over the
 *   same 12 weeks, on F1, F2, Lent1 and Lent2: ⌈8 × 12 ÷ 2⌉ = 48 games a
 *   division, 240 to place. Pilot League's setup chooses the five
 *   divisions and the four fields.
 * - Westside Owners (`ownersAdmin`), owner of Lent Park, books Lent2 at
 *   owner priority, so Pilot League's builds may only book over it: its Owners
 *   division's games fill Lent2 9 AM–5 PM on the first four Saturdays of the
 *   window (four two-hour games each), and its Owners Blue team practices
 *   on Lent2 Tuesdays and Thursdays 5–7 PM all 12 weeks.
 *
 * Manifest ids: `league`, `season`, `ownersLeague`, `ownersDivision`,
 * `lentVenue`, `lent1`, `lent2`, `pilotVenue`, `f1`, `f2`, a division id by its
 * name (`Juniors`, `Majors`, `AAA`, `AA`, `A`), and `windowStartsOn`'s
 * Monday as `practiceStartsOn` on the manifest.
 */

export const WORLD = 'pilot-practices'

export const DIVISIONS = ['Juniors', 'Majors', 'AAA', 'AA', 'A']
export const TEAMS_PER_DIVISION = 8
export const WEEKS = 12

export const PRACTICE_HOURS: WeekdayHours[] = [1, 2, 3, 4, 5].map(weekday => ({
  weekday,
  start: '17:00',
  end: '21:00'
}))
export const PRACTICE_SETTINGS = {
  practiceMinutes: 60,
  shareTeams: 1,
  weekdayPractices: 2,
  weekendPractices: 0
} as const

export const GAME_SETTINGS = {
  fieldSize: '46/60',
  gameMinutes: 90,
  bufferMinutes: 15,
  regularGames: 12
} as const

/** The Saturdays of the window Westside Owners' games fill on Lent2. */
export const OWNER_SATURDAYS = 4

/** Owners' games on each of those Saturdays, two hours each from 9 AM. */
const OWNER_GAMES: Array<{
  start: string
  end: string
  teams: [number, number]
}> = [
  { start: '09:00', end: '11:00', teams: [0, 1] },
  { start: '11:00', end: '13:00', teams: [2, 3] },
  { start: '13:00', end: '15:00', teams: [0, 2] },
  { start: '15:00', end: '17:00', teams: [1, 3] }
]

const PEOPLE = {
  admin: { first: 'Tony', last: 'Gwynn' },
  ownersAdmin: { first: 'Trevor', last: 'Hoffman' }
}

export async function runPilotPractices(
  context: WorldContext,
  now = new Date()
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, WORLD, role, person)
  const ids: Record<string, string> = {}
  const startsOn = windowStartsOn(now)
  const endsOn = addDays(startsOn, WEEKS * 7 - 1)

  const owners = await insertLeague(
    db,
    `Westside Owners ${nonce}`,
    accounts.ownersAdmin.userId,
    now
  )
  ids.ownersLeague = owners
  const lent = await insertVenue(
    db,
    {
      placeId: `fixture:${WORLD}:lent:${nonce}`,
      name: `Lent Park ${nonce}`,
      league: owners,
      admin: accounts.ownersAdmin.userId,
      fields: [
        { name: 'Lent1', sizes: [GAME_SETTINGS.fieldSize] },
        { name: 'Lent2', sizes: [GAME_SETTINGS.fieldSize] }
      ],
      hours: FIELD_HOURS,
      latitude: 40.02,
      longitude: -75.22
    },
    now
  )
  ids.lentVenue = lent.venue
  ;[ids.lent1, ids.lent2] = lent.fields

  const league = await insertLeague(
    db,
    `Pilot League ${nonce}`,
    accounts.admin.userId,
    now
  )
  ids.league = league
  const pilot = await insertVenue(
    db,
    {
      placeId: `fixture:${WORLD}:pilot:${nonce}`,
      name: `Pilot Park ${nonce}`,
      league,
      admin: accounts.admin.userId,
      fields: [
        { name: 'F1', sizes: [GAME_SETTINGS.fieldSize] },
        { name: 'F2', sizes: [GAME_SETTINGS.fieldSize] }
      ],
      hours: FIELD_HOURS,
      latitude: 40.04,
      longitude: -75.24
    },
    now
  )
  ids.pilotVenue = pilot.venue
  ;[ids.f1, ids.f2] = pilot.fields
  const fields = [ids.f1, ids.f2, ids.lent1, ids.lent2]
  await insertLeagueFieldTimes(db, league, fields, FIELD_HOURS)

  const season = await insertSeason(db, league, {
    name: 'Spring',
    startsOn,
    endsOn
  })
  ids.season = season
  const divisionIds: string[] = []
  for (const name of DIVISIONS) {
    const division = await insertDivision(db, {
      league,
      season,
      name,
      startsOn,
      endsOn
    })
    divisionIds.push(division)
    ids[name] = division
    for (let n = 1; n <= TEAMS_PER_DIVISION; n++)
      ids[`${name}Team${n}`] = await insertTeam(db, {
        name: `${name} ${n}`,
        league,
        parent: division,
        divisions: [division]
      })
    await insertGameSettings(db, division, {
      fieldIds: fields,
      fieldSize: GAME_SETTINGS.fieldSize,
      gameMinutes: GAME_SETTINGS.gameMinutes,
      bufferMinutes: GAME_SETTINGS.bufferMinutes,
      regularGames: GAME_SETTINGS.regularGames,
      startsOn,
      endsOn,
      windows: [{ from: startsOn, until: endsOn, hours: SATURDAY_WINDOW }]
    })
    await db
      .insertInto('division_practice_settings')
      .values({
        division_id: division,
        field_ids: fields,
        practice_minutes: PRACTICE_SETTINGS.practiceMinutes,
        same_slot: false,
        share_teams: PRACTICE_SETTINGS.shareTeams,
        blocks: JSON.stringify([
          {
            from: startsOn,
            until: endsOn,
            hours: PRACTICE_HOURS,
            weekdayPractices: PRACTICE_SETTINGS.weekdayPractices,
            weekendPractices: PRACTICE_SETTINGS.weekendPractices
          }
        ]),
        blackouts: []
      })
      .execute()
  }
  await db
    .insertInto('league_schedule_setups')
    .values({
      league_id: league,
      division_ids: divisionIds,
      field_ids: fields,
      added_field_ids: [ids.lent1, ids.lent2]
    })
    .execute()

  // Westside Owners' bookings on Lent2.
  const ownersDivision = await insertDivision(db, {
    league: owners,
    season: null,
    name: 'Owners',
    startsOn,
    endsOn
  })
  ids.ownersDivision = ownersDivision
  const ownerTeams: string[] = []
  for (const color of ['Blue', 'Gold', 'Green', 'Gray'])
    ownerTeams.push(
      await insertTeam(db, {
        name: `Owners ${color}`,
        league: owners,
        parent: ownersDivision,
        divisions: [ownersDivision]
      })
    )
  const lent2 = { id: ids.lent2, venue: `Lent Park ${nonce}`, size: '46/60' }
  for (let week = 0; week < OWNER_SATURDAYS; week++) {
    const saturday = addDays(startsOn, week * 7 + 5)
    for (const game of OWNER_GAMES)
      await insertGame(
        db,
        {
          division: ownersDivision,
          home: ownerTeams[game.teams[0]],
          away: ownerTeams[game.teams[1]],
          date: saturday,
          start: game.start,
          end: game.end,
          field: lent2
        },
        now
      )
  }
  const practices = []
  for (let week = 0; week < WEEKS; week++)
    for (const offset of [1, 3]) {
      const date = addDays(startsOn, week * 7 + offset)
      practices.push({
        id: makeId('teamEvent'),
        team_id: ownerTeams[0],
        division_id: ownersDivision,
        field_id: ids.lent2,
        title: 'Practice',
        event_type: 'practice' as const,
        start_at: new Date(wallInstant(date, '17:00', TIMEZONE)),
        end_at: new Date(wallInstant(date, '19:00', TIMEZONE)),
        timezone: TIMEZONE,
        venue: `Lent Park ${nonce}`,
        status: 'scheduled' as const
      })
    }
  await db.insertInto('team_events').values(practices).execute()
  return {
    world: WORLD,
    nonce,
    accounts,
    ids,
    practiceStartsOn: startsOn
  }
}
