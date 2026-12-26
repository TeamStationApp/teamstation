import { makeId } from '../../../common/ids'
import { fixtureTypes } from '../../../test/umpireTypes'
import { atomic } from '../../db/atomic'
import { addManagement } from '../../groups/participation'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

/*
 * The world `umpire-league` (`runUmpireLeague`): the league the umpire
 * browser specs start from, as `umpireBrowserFixture` and
 * `readyUmpireBrowser` (`src/test/umpireBrowserFixture.ts`, on the
 * `groupFixture` of `src/test/groupFixtures.ts`) left it, with umpire
 * management ready.
 *
 * - Demo League (`league`): Ada Lee (`ada`) administers it; Demo Regular
 *   (`regular`, America/Los_Angeles) and Demo Playoffs (`playoffs`, ended),
 *   each with Demo Hawks (`hawks`, in Demo Regular) and Demo Eagles
 *   (`eagles`). Umpire management and team credits on; the Plate and Field
 *   types (`plate`, `field`); the majors level (`majors`), which Demo
 *   Regular requires with one Plate and one Field umpire; Uma Lee (`uma`) a
 *   member, its umpire, certified majors Plate.
 * - Demo Visitors (`visitors`): Lou Gehrig's (`lou`) league, with Demo
 *   Tournament (`tournament`) and Demo Eagles in it.
 * - Billy Lee (`billy`) plays for Demo Hawks; Uma is his guardian and Bobby
 *   Lee's (`bobby`). Uma also administers Demo Standalone and the team Demo
 *   Visitors; Ada manages a Demo Hawks of her own (`accountTeam`), in no
 *   league.
 * - One game (`game`): Demo Hawks at home to Demo Eagles, Saturday Apr 3,
 *   5:00 pm in Los Angeles, at Field 1, noted "North diamond entrance".
 *
 * The legacy fixture ran its server at UMPIRE_BROWSER_NOW (TS_UMPIRE_NOW),
 * 2027-04-01. A stack's server runs on the real clock, which decides which
 * divisions are current (`divisionCurrent`, the schedule's ended divisions) and
 * which assignments may still be withdrawn. So every legacy date is moved
 * YEAR_SHIFT years on, to a year whose calendar is 2027's (Apr 3 is still a
 * Saturday, and in daylight saving time), which a real clock will not reach
 * for years: the divisions stay current, the games stay ahead. Demo Playoffs,
 * which had ended by UMPIRE_BROWSER_NOW, is put in 2025 instead, so it has
 * ended at any real date. A page that decides by date pins its clock to
 * `browserNow`, the moved UMPIRE_BROWSER_NOW. Names keep the legacy text the
 * specs and their goldens read; the nonce is in every address and id.
 */

/** Copied from `src/test/umpireBrowserFixture.ts`, which loads `groupFixtures`. */
export const UMPIRE_BROWSER_NOW = '2027-04-01T12:00:00Z'

/** 2038's calendar is 2027's. */
export const YEAR_SHIFT = 11

/** A legacy (2027) date or instant, YEAR_SHIFT years on. */
export function shifted(legacy: string): string {
  return `${Number(legacy.slice(0, 4)) + YEAR_SHIFT}${legacy.slice(4)}`
}

const WORLD = 'umpire-league'

const PEOPLE: Record<string, Person> = {
  ada: { first: 'Ada', last: 'Lee' },
  lou: { first: 'Lou', last: 'Gehrig' },
  uma: { first: 'Uma', last: 'Lee' },
  billy: { first: 'Billy', last: 'Lee' },
  bobby: { first: 'Bobby', last: 'Lee' }
}

/** `groupFixtures`' `demoLocality`, copied: that module loads chai. */
const DEMO_LOCALITY = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}

export async function runUmpireLeague(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, WORLD, role, person)
  const { ada, lou, uma, billy, bobby } = accounts
  const admin = async (
    userId: string,
    scope: 'league' | 'division' | 'team',
    id: string
  ): Promise<void> => {
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId,
        scope_type: scope,
        scope_id: id,
        role: 'admin',
        granted_by: userId
      })
      .execute()
  }
  const league = async (name: string, by: string): Promise<string> => {
    const id = makeId('league')
    await db
      .insertInto('leagues')
      .values({ id, name, locality: JSON.stringify(DEMO_LOCALITY) })
      .execute()
    await admin(by, 'league', id)
    return id
  }
  const division = async (
    name: string,
    by: string,
    leagueId: string | null,
    dates: { starts: string; ends: string; timezone: string }
  ): Promise<string> => {
    const id = makeId('division')
    await db
      .insertInto('divisions')
      .values({
        id,
        name,
        league_id: leagueId,
        year: Number(dates.starts.slice(0, 4)),
        starts_on: dates.starts,
        ends_on: dates.ends,
        timezone: dates.timezone
      })
      .execute()
    await admin(by, 'division', id)
    return id
  }
  const team = async (
    name: string,
    by: string,
    leagueId: string | null,
    parent: string | null
  ): Promise<string> => {
    const id = makeId('team')
    await db
      .insertInto('teams')
      .values({
        id,
        name,
        league_id: leagueId,
        locality: JSON.stringify(DEMO_LOCALITY),
        created_from: 'manual',
        kind: 'full'
      })
      .execute()
    if (parent != null)
      await atomic(db, async trx => {
        await addManagement(trx, [{ teamId: id, divisionId: parent }])
      })
    await admin(by, 'team', id)
    return id
  }

  // accountHarness's own team, whose player groupFixture made its manager.
  const accountTeam = makeId('team')
  await db
    .insertInto('teams')
    .values({ id: accountTeam, name: 'Demo Hawks' })
    .execute()
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: ada.userId,
      team_id: accountTeam,
      role: 'manager',
      is_player: true
    })
    .execute()

  const demoLeague = await league('Demo League', ada.userId)
  const visitors = await league('Demo Visitors', lou.userId)
  const regular = await division('Demo Regular', ada.userId, demoLeague, {
    starts: shifted('2027-03-02'),
    ends: shifted('2027-06-30'),
    timezone: 'America/Los_Angeles'
  })
  const playoffs = await division('Demo Playoffs', ada.userId, demoLeague, {
    starts: '2025-09-01',
    ends: '2025-12-22',
    timezone: 'UTC'
  })
  const tournament = await division('Demo Tournament', lou.userId, visitors, {
    starts: shifted('2027-03-01'),
    ends: shifted('2027-05-31'),
    timezone: 'UTC'
  })
  const standaloneDivision = await division(
    'Demo Standalone',
    uma.userId,
    null,
    {
      starts: shifted('2027-03-01'),
      ends: shifted('2027-05-31'),
      timezone: 'UTC'
    }
  )
  const hawks = await team('Demo Hawks', ada.userId, demoLeague, regular)
  const eagles = await team('Demo Eagles', lou.userId, visitors, tournament)
  const visitorsTeam = await team('Demo Visitors', uma.userId, null, null)

  await db
    .insertInto('league_members')
    .values({
      id: makeId('leagueMember'),
      league_id: demoLeague,
      user_id: uma.userId,
      role: 'member'
    })
    .execute()
  await db
    .insertInto('user_links')
    .values(
      [billy, bobby].map(child => ({
        id: makeId('userLink'),
        user_id: uma.userId,
        related_user_id: child.userId,
        kind: 'guardian' as const
      }))
    )
    .execute()
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      team_id: hawks,
      user_id: billy.userId,
      is_player: true,
      role: 'member'
    })
    .execute()
  await db
    .insertInto('division_teams')
    // The Hawks play in Demo Regular already, which manages them.
    .values(
      [
        [hawks, playoffs],
        [eagles, regular],
        [eagles, playoffs]
      ].map(([teamId, divisionId]) => ({
        division_id: divisionId,
        team_id: teamId,
        active: true
      }))
    )
    .execute()
  const game = makeId('game')
  await db
    .insertInto('games')
    .values({
      id: game,
      division_id: regular,
      home_team_id: hawks,
      away_team_id: eagles,
      start_at: new Date(shifted('2027-04-04T00:00:00Z')),
      end_at: new Date(shifted('2027-04-04T02:00:00Z')),
      timezone: 'America/Los_Angeles',
      venue: 'Field 1',
      notes: 'North diamond entrance',
      status: 'scheduled'
    })
    .execute()

  // readyUmpireBrowser: the types, management and credits, the majors level
  // Demo Regular requires, its counts, and Uma its certified umpire.
  const typeIds: Record<string, string> = {}
  for (const type of fixtureTypes) {
    const id = makeId('umpireType')
    typeIds[type.name] = id
    await db
      .insertInto('umpire_types')
      .values({
        id,
        league_id: demoLeague,
        name: type.name,
        position: type.position
      })
      .execute()
  }
  const plate = typeIds.Plate
  const field = typeIds.Field
  await db
    .updateTable('leagues')
    .set({ umpire_management: true, umpire_credits: true })
    .where('id', '=', demoLeague)
    .execute()
  const majors = makeId('umpireLevel')
  await db
    .insertInto('umpire_levels')
    .values({ id: majors, league_id: demoLeague, name: 'majors', position: 0 })
    .execute()
  await db
    .insertInto('division_umpire_requirements')
    .values({ division_id: regular, level_id: majors })
    .execute()
  await db
    .insertInto('division_umpire_type_requirements')
    .values([
      {
        division_id: regular,
        type_id: plate,
        required_count: 1,
        optional_count: 0
      },
      {
        division_id: regular,
        type_id: field,
        required_count: 1,
        optional_count: 0
      }
    ])
    .execute()
  await db
    .insertInto('league_umpires')
    .values({
      league_id: demoLeague,
      user_id: uma.userId,
      granted_by: ada.userId
    })
    .execute()
  await db
    .insertInto('umpire_certifications')
    .values({
      user_id: uma.userId,
      level_id: majors,
      type_id: plate,
      enabled: true
    })
    .execute()

  return {
    world: WORLD,
    nonce,
    accounts,
    ids: {
      league: demoLeague,
      visitors,
      regular,
      playoffs,
      tournament,
      standaloneDivision,
      hawks,
      eagles,
      visitorsTeam,
      accountTeam,
      game,
      plate,
      field,
      majors,
      browserNow: shifted(UMPIRE_BROWSER_NOW),
      yearShift: String(YEAR_SHIFT)
    }
  }
}
