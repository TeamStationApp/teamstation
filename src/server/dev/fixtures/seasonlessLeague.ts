import { makeId } from '../../../common/ids'
import { atomic } from '../../db/atomic'
import { addManagement } from '../../groups/participation'
import { coordinateColumns } from '../../location/places'
import { grantStartingCredits } from '../../sponsors/credits'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/**
 * League divisions with no season, beside one season, for
 * `e2e/tests/schedule/seasons/seasonless-divisions`. Every league, division
 * and team name ends in a space and the world's nonce (`Majors <nonce>`), so
 * a scenario names its own copy; the seasons are named plainly, as a
 * league's admin names them ("Spring 2027"), since they live inside their
 * league.
 *
 * - Riverside LL, run by `leagueAdmin`: seasonless divisions Majors (from
 *   2027-03-01, no teams), Minors (from 2026-09-01, run by `divisionAdmin`
 *   alone) and 10U (from 2027-03-15); season Spring 2027 (from 2027-03-08)
 *   holding 12U. Its Divisions tab reads 10U, Spring 2027, Majors, Minors.
 * - Tigers and Owls, Riverside LL's teams: Tigers play in 12U and Minors,
 *   Owls in 10U and 12U, so 10U cannot join Spring 2027 (TS001).
 * - `divisionMember` is staff (a coach) of 12U and of 10U.
 * - Labor Day Classic, a division of no league, run by `classicAdmin`.
 * - Lakeside LL, run by `lakesideAdmin`: the seasons Spring 2024 through Fall
 *   2026 (one division each named for its season, Fall 2026 two), Winter 2027
 *   holding one, and fourteen seasonless clinics, Clinic n from 2023-01-n:
 *   21 top-level entries on its Divisions tab, one past a page. Its nineteen
 *   teams (`LAKESIDE_TEAMS`), most recent first: by their newest division's
 *   start, those in no dated division by the day they were made, one of them
 *   a placeholder it keeps. Lakeside Reserves 1 alone has an administrator of
 *   its own (`classicAdmin`), so it alone can leave the league.
 * - `homeUser` is a member of the seven divisions of Lakeside LL's first six
 *   seasons, and follows Lakeside Winter 2027.
 */

const WORLD = 'seasonless-league'

/** Invented people with MLB players' names, by role. */
const PEOPLE = {
  leagueAdmin: { first: 'Ozzie', last: 'Smith' },
  divisionAdmin: { first: 'Cal', last: 'Ripken' },
  divisionMember: { first: 'Ernie', last: 'Banks' },
  homeUser: { first: 'Willie', last: 'Mays' },
  classicAdmin: { first: 'Tony', last: 'Gwynn' },
  lakesideAdmin: { first: 'Rod', last: 'Carew' }
} as const

const LOCALITY = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}

/** A season or a division's dates. */
interface Dates {
  startsOn: string
  endsOn: string
}

/** Riverside LL's seasonless divisions, by id key. */
export const RIVERSIDE_DIVISIONS = {
  majors: { name: 'Majors', startsOn: '2027-03-01', endsOn: '2027-05-31' },
  minors: { name: 'Minors', startsOn: '2026-09-01', endsOn: '2026-11-30' },
  tenU: { name: '10U', startsOn: '2027-03-15', endsOn: '2027-06-15' }
} as const

export const SPRING_2027 = {
  name: 'Spring 2027',
  startsOn: '2027-03-08',
  endsOn: '2027-06-30'
} as const

/** Lakeside LL's seasons, oldest first, and the divisions each holds. */
export const LAKESIDE_SEASONS: ReadonlyArray<{
  key: string
  name: string
  startsOn: string
  endsOn: string
  divisions: string[]
}> = [
  {
    key: 'spring2024',
    name: 'Spring 2024',
    startsOn: '2024-03-01',
    endsOn: '2024-06-30',
    divisions: ['Lakeside Spring 2024']
  },
  {
    key: 'fall2024',
    name: 'Fall 2024',
    startsOn: '2024-09-01',
    endsOn: '2024-11-30',
    divisions: ['Lakeside Fall 2024']
  },
  {
    key: 'spring2025',
    name: 'Spring 2025',
    startsOn: '2025-03-01',
    endsOn: '2025-06-30',
    divisions: ['Lakeside Spring 2025']
  },
  {
    key: 'fall2025',
    name: 'Fall 2025',
    startsOn: '2025-09-01',
    endsOn: '2025-11-30',
    divisions: ['Lakeside Fall 2025']
  },
  {
    key: 'spring2026',
    name: 'Spring 2026',
    startsOn: '2026-03-01',
    endsOn: '2026-06-30',
    divisions: ['Lakeside Spring 2026']
  },
  {
    key: 'fall2026',
    name: 'Fall 2026',
    startsOn: '2026-09-01',
    endsOn: '2026-11-30',
    divisions: ['Lakeside Fall 2026 Majors', 'Lakeside Fall 2026 Minors']
  },
  {
    key: 'winter2027',
    name: 'Winter 2027',
    startsOn: '2026-12-01',
    endsOn: '2027-02-28',
    divisions: ['Lakeside Winter 2027']
  }
]

/** Lakeside LL's seasonless clinics: Clinic n starts 2023-01-n. */
export const LAKESIDE_CLINICS = 14

/** "Lakeside Clinic 01" … "Lakeside Clinic 14". */
export function clinicName(n: number): string {
  return `Lakeside Clinic ${String(n).padStart(2, '0')}`
}

/**
 * Lakeside LL's teams in the order its Teams tab lists them. Each is made on
 * `createdOn`, which places only those in no division; `divisions` are its
 * Lakeside divisions, and `kept` is a placeholder in none that the league
 * keeps.
 */
export const LAKESIDE_TEAMS: ReadonlyArray<{
  name: string
  createdOn: string
  divisions?: string[]
  kept?: boolean
}> = [
  // Its newest division counts, not its oldest or the day it was made.
  {
    name: 'Lakeside Comets',
    createdOn: '2024-01-15',
    divisions: ['Lakeside Spring 2024', 'Lakeside Winter 2027']
  },
  { name: 'Lakeside Visitors', createdOn: '2026-10-15', kept: true },
  // Two divisions that start together: by name.
  {
    name: 'Lakeside Anchors',
    createdOn: '2024-01-15',
    divisions: ['Lakeside Fall 2026 Minors']
  },
  {
    name: 'Lakeside Bison',
    createdOn: '2026-11-15',
    divisions: ['Lakeside Fall 2026 Majors']
  },
  ...Array.from({ length: 15 }, (_, index) => ({
    name: `Lakeside Reserves ${15 - index}`,
    createdOn: `2025-06-${String(15 - index).padStart(2, '0')}`
  }))
]

/** An id key for a Lakeside division or team: its name in camel case. */
export function lakesideKey(name: string): string {
  const words = name.split(' ')
  return words
    .map((word, i) =>
      i === 0 ? word.toLowerCase() : word[0].toUpperCase() + word.slice(1)
    )
    .join('')
}

export async function runSeasonlessLeague(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const now = new Date()
  const named = (name: string): string => `${name} ${nonce}`
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, WORLD, role, person)
  // Confirmed addresses, so an address names its account to Add People.
  await db
    .updateTable('user_emails')
    .set({ verified_at: now })
    .where(
      'user_id',
      'in',
      Object.values(accounts).map(account => account.userId)
    )
    .execute()
  const ids: Record<string, string> = {}

  const role = async (
    userId: string,
    scopeType: 'league' | 'division' | 'team',
    scopeId: string,
    held: 'admin' | 'coach' = 'admin'
  ): Promise<void> => {
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId,
        scope_type: scopeType,
        scope_id: scopeId,
        role: held,
        granted_by: userId,
        granted_at: now
      })
      .execute()
  }
  const league = async (name: string, owner: string): Promise<string> => {
    const id = makeId('league')
    await db
      .insertInto('leagues')
      .values({
        id,
        name: named(name),
        locality: JSON.stringify(LOCALITY),
        ...coordinateColumns(LOCALITY)
      })
      .execute()
    // As a league made through the API: its sponsor credits.
    await grantStartingCredits(db, id)
    await role(owner, 'league', id)
    return id
  }
  const season = async (
    leagueId: string,
    made: Dates & { name: string }
  ): Promise<string> => {
    const id = makeId('season')
    await db
      .insertInto('seasons')
      .values({
        id,
        league_id: leagueId,
        name: made.name,
        starts_on: made.startsOn,
        ends_on: made.endsOn,
        timezone: 'UTC'
      })
      .execute()
    return id
  }
  const division = async (
    name: string,
    dates: Dates,
    leagueId: string | null,
    seasonId: string | null = null
  ): Promise<string> => {
    const id = makeId('division')
    await db
      .insertInto('divisions')
      .values({
        id,
        name: named(name),
        league_id: leagueId,
        season_id: seasonId,
        year: Number(dates.startsOn.slice(0, 4)),
        starts_on: dates.startsOn,
        ends_on: dates.endsOn,
        timezone: 'UTC'
      })
      .execute()
    return id
  }
  const team = async (
    name: string,
    leagueId: string | null,
    made: { createdOn?: string; kept?: boolean } = {}
  ): Promise<string> => {
    const id = makeId('team')
    await db
      .insertInto('teams')
      .values({
        id,
        name: named(name),
        // A placeholder is kept by its league, not in it.
        ...(made.kept === true
          ? {
              custodian_type: 'league' as const,
              custodian_id: leagueId,
              kind: 'external' as const
            }
          : { league_id: leagueId, kind: 'full' as const }),
        locality: JSON.stringify(LOCALITY),
        ...coordinateColumns(LOCALITY),
        created_from: 'manual',
        ...(made.createdOn == null
          ? {}
          : { created_at: `${made.createdOn}T12:00:00Z` })
      })
      .execute()
    return id
  }
  const plays = async (
    teamId: string,
    divisionIds: string[]
  ): Promise<void> => {
    await db
      .insertInto('division_teams')
      .values(
        divisionIds.map(divisionId => ({
          division_id: divisionId,
          team_id: teamId,
          active: true
        }))
      )
      .execute()
  }

  const { leagueAdmin, divisionAdmin, divisionMember, homeUser } = accounts

  // Riverside LL.
  ids.riverside = await league('Riverside LL', leagueAdmin.userId)
  for (const [key, made] of Object.entries(RIVERSIDE_DIVISIONS))
    ids[key] = await division(made.name, made, ids.riverside)
  ids.spring2027 = await season(ids.riverside, SPRING_2027)
  ids.twelveU = await division(
    '12U',
    SPRING_2027,
    ids.riverside,
    ids.spring2027
  )
  await role(divisionAdmin.userId, 'division', ids.minors)
  await role(divisionMember.userId, 'division', ids.twelveU, 'coach')
  await role(divisionMember.userId, 'division', ids.tenU, 'coach')
  ids.tigers = await team('Tigers', ids.riverside)
  ids.owls = await team('Owls', ids.riverside)
  await plays(ids.tigers, [ids.twelveU, ids.minors])
  await plays(ids.owls, [ids.tenU, ids.twelveU])
  // Each reports to a division of its league.
  await atomic(db, async trx => {
    await addManagement(trx, [
      { teamId: ids.tigers, divisionId: ids.twelveU },
      { teamId: ids.owls, divisionId: ids.tenU }
    ])
  })

  // Labor Day Classic, in no league.
  ids.laborDay = await division(
    'Labor Day Classic',
    { startsOn: '2026-09-05', endsOn: '2026-09-07' },
    null
  )
  await role(accounts.classicAdmin.userId, 'division', ids.laborDay)

  // Lakeside LL: seven seasons and fourteen clinics.
  ids.lakeside = await league('Lakeside LL', accounts.lakesideAdmin.userId)
  const member: string[] = []
  for (const made of LAKESIDE_SEASONS) {
    ids[made.key] = await season(ids.lakeside, made)
    for (const name of made.divisions) {
      const id = await division(name, made, ids.lakeside, ids[made.key])
      ids[lakesideKey(name)] = id
      if (made.key !== 'winter2027') member.push(id)
    }
  }
  for (let n = 1; n <= LAKESIDE_CLINICS; n++) {
    const day = `2023-01-${String(n).padStart(2, '0')}`
    ids[lakesideKey(clinicName(n))] = await division(
      clinicName(n),
      { startsOn: day, endsOn: `2023-02-${String(n).padStart(2, '0')}` },
      ids.lakeside
    )
  }
  for (const made of LAKESIDE_TEAMS) {
    const id = await team(made.name, ids.lakeside, made)
    ids[lakesideKey(made.name)] = id
    if (made.divisions != null)
      await plays(
        id,
        made.divisions.map(name => ids[lakesideKey(name)])
      )
  }
  // The one team with an administrator of its own, so it can leave its league.
  await role(accounts.classicAdmin.userId, 'team', ids.lakesideReserves1)
  await db
    .insertInto('division_members')
    .values(
      member.map(divisionId => ({
        id: makeId('divisionMember'),
        user_id: homeUser.userId,
        division_id: divisionId,
        joined_at: now
      }))
    )
    .execute()
  await db
    .insertInto('follows')
    .values({
      user_id: homeUser.userId,
      group_type: 'division',
      group_id: ids.lakesideWinter2027
    })
    .execute()
  return { world: WORLD, nonce, accounts, ids }
}
