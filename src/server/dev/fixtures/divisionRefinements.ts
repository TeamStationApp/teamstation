import { asGameProposal } from '../../../common/gameApprovals'
import { makeId } from '../../../common/ids'
import { atomic } from '../../db/atomic'
import { addManagement } from '../../groups/participation'
import { coordinateColumns } from '../../location/places'
import { proposeGame } from '../../schedule/gameApprovals'
import { grantStartingCredits } from '../../sponsors/credits'
import { ensureGumboId } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/**
 * The division the schedule specs (`e2e/tests/schedule/divisions/*`) open: what
 * `src/test/groupFixtures.ts`'s `groupFixture` and
 * `src/test/divisionGameRefinementsFixture.ts`'s `refinementsFixture` made
 * through the API, written here as rows on the world's own database, with
 * no loopback server and no proxy in front of it.
 *
 * - Two leagues: Demo League A, whose `admin` runs its Demo Regular and
 *   Demo Playoffs divisions, and Demo League B, whose `opponent` runs Demo
 *   Tournament; and `visitors`' own Demo Standalone division.
 * - Demo Hawks (managed by Demo Regular, `admin`'s), Demo Eagles (managed by
 *   Demo Tournament, `opponent`'s), Demo Visitors (`visitors`', on its own),
 *   and Demo Comets, Owls, Foxes and Unscheduled, which Demo Regular manages
 *   and nobody administers directly; Demo Foxes is a placeholder the division
 *   holds. Every one but Demo Visitors plays in Demo Regular.
 * - Demo Bears, Wolves, Herons and Otters, four more of Demo Regular's
 *   teams with no games: their standings rows make the division page taller
 *   than a 2,424 px phone, so its section strip docks there too.
 * - Six final results (one an exhibition), the two scheduled games the
 *   settings screens edit, a box score line for `child`, who plays for Demo
 *   Comets only, and Demo Hawks' pending proposal to Demo Visitors.
 *
 * Every name carries the world's nonce after the legacy one (`Demo Hawks
 * <nonce>`), so the specs build them from it. Every date is the legacy one
 * moved by whole days, as the browser module moved it: 2026-10-06 is the
 * day the world was seeded (`ids.referenceDay`), so the results are past
 * and the scheduled games ahead.
 */

const WORLD = 'division-refinements'

/** Copied from `src/test/groupFixtures.ts` (`demoLocality`). */
const DEMO_LOCALITY = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}

/** The day the legacy dates were written for; it becomes the seeding day. */
export const REFERENCE_DAY = '2026-10-06'

const DAY_MS = 86_400_000

/** `iso` moved by whole days so that REFERENCE_DAY is `now`'s day (UTC). */
export function shiftedDate(iso: string, now: Date): Date {
  const offset =
    Math.floor(now.getTime() / DAY_MS) * DAY_MS - Date.parse(REFERENCE_DAY)
  return new Date(Date.parse(iso) + offset)
}

/**
 * The people. Their names are the legacy fixture's, which its checks read
 * ("League admin", "Demo C" in the stats, no "Demo Child Player" on the
 * division's People tab); copied from `refinementsFixture`.
 */
const PEOPLE = {
  admin: { first: 'Demo', last: 'League Admin' },
  opponent: { first: 'Demo', last: 'Opponent Admin' },
  visitors: { first: 'Demo', last: 'Visitors Admin' },
  child: { first: 'Demo', last: 'Child Player' }
} as const

/** The teams, by the key the specs use, and their legacy names. */
export const TEAM_NAMES = {
  Hawks: 'Demo Hawks',
  Eagles: 'Demo Eagles',
  Visitors: 'Demo Visitors',
  Comets: 'Demo Comets',
  Owls: 'Demo Owls',
  Foxes: 'Demo Foxes',
  Unscheduled: 'Demo Unscheduled',
  Bears: 'Demo Bears',
  Wolves: 'Demo Wolves',
  Herons: 'Demo Herons',
  Otters: 'Demo Otters'
} as const

type TeamKey = keyof typeof TEAM_NAMES

/** The teams Demo Regular made and nobody administers directly. */
const MANAGED = ['Comets', 'Owls', 'Foxes', 'Unscheduled'] as const

/** Demo Regular's teams with no games, which only lengthen its page. */
export const UNPLAYED = ['Bears', 'Wolves', 'Herons', 'Otters'] as const

/**
 * The final results: id key, home, away, start, home and away runs, and
 * whether it was an exhibition. Copied from `refinementsFixture`.
 */
export const RESULTS: ReadonlyArray<
  readonly [string, TeamKey, TeamKey, string, number, number, boolean]
> = [
  ['hawksEagles', 'Hawks', 'Eagles', '2026-09-01T18:00:00Z', 5, 2, false],
  ['eaglesHawks', 'Eagles', 'Hawks', '2026-09-05T18:00:00Z', 4, 4, false],
  ['cometsHawks', 'Comets', 'Hawks', '2026-09-09T18:00:00Z', 6, 1, false],
  ['owlsComets', 'Owls', 'Comets', '2026-09-12T18:00:00Z', 2, 7, false],
  ['foxesOwls', 'Foxes', 'Owls', '2026-09-16T18:00:00Z', 3, 8, false],
  ['hawksVisitors', 'Hawks', 'Visitors', '2026-09-20T18:00:00Z', 7, 0, true]
]

/** The settings screens' games, copied from `refinementsFixture`. */
export const SETTINGS_GAME = {
  startAt: '2026-10-15T18:30:00Z',
  venue: 'Demo Field'
}
export const MANAGED_GAME = {
  startAt: '2026-10-16T18:30:00Z',
  venue: 'Demo Managed Field'
}
export const PENDING_PROPOSAL = {
  startAt: '2026-10-18T18:00:00Z',
  venue: 'Demo Practice Field'
}

export async function runDivisionRefinements(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const now = new Date()
  const dateOf = (iso: string): Date => shiftedDate(iso, now)
  const named = (name: string): string => `${name} ${nonce}`
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, WORLD, role, person)
  const { admin, opponent, visitors, child } = accounts
  // Every address is confirmed, as the legacy fixture's accounts were
  // (`src/test/accountHarness.ts`): an address names an account to Add people
  // and to an administrator invitation, and makes one's own invitation a
  // Save, only once confirmed (`accountForAddress` in
  // `src/server/invites/grants.ts`, `src/server/routes/groups.ts`,
  // `PromoteExternalScreen.tsx`).
  await db
    .updateTable('user_emails')
    .set({ verified_at: now })
    .where(
      'user_id',
      'in',
      Object.values(accounts).map(account => account.userId)
    )
    .execute()
  const ids: Record<string, string> = {
    referenceDay: dateOf(`${REFERENCE_DAY}T00:00:00Z`)
      .toISOString()
      .slice(0, 10)
  }

  const adminRole = async (
    userId: string,
    scopeType: 'league' | 'division' | 'team',
    scopeId: string
  ): Promise<void> => {
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId,
        scope_type: scopeType,
        scope_id: scopeId,
        role: 'admin',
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
        locality: JSON.stringify(DEMO_LOCALITY),
        ...coordinateColumns(DEMO_LOCALITY)
      })
      .execute()
    // As a league made through the API: its sponsor credits.
    await grantStartingCredits(db, id)
    await adminRole(owner, 'league', id)
    return id
  }
  const division = async (
    name: string,
    owner: string,
    leagueId: string | null
  ): Promise<string> => {
    const id = makeId('division')
    await db
      .insertInto('divisions')
      .values({
        id,
        name: named(name),
        league_id: leagueId,
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    await adminRole(owner, 'division', id)
    return id
  }
  const team = async (
    key: TeamKey,
    parent: { division: string; league: string | null } | null,
    owner: string | null
  ): Promise<string> => {
    const id = makeId('team')
    await db
      .insertInto('teams')
      .values({
        id,
        name: named(TEAM_NAMES[key]),
        league_id: parent?.league ?? null,
        locality: JSON.stringify(DEMO_LOCALITY),
        ...coordinateColumns(DEMO_LOCALITY),
        created_from: 'manual',
        kind: 'full'
      })
      .execute()
    if (parent != null)
      await atomic(db, async trx => {
        await addManagement(trx, [{ teamId: id, divisionId: parent.division }])
      })
    if (owner != null) await adminRole(owner, 'team', id)
    ids[key] = id
    return id
  }

  ids.league = await league('Demo League A', admin.userId)
  ids.leagueB = await league('Demo League B', opponent.userId)
  ids.division = await division('Demo Regular', admin.userId, ids.league)
  ids.playoffs = await division('Demo Playoffs', admin.userId, ids.league)
  ids.divisionB = await division(
    'Demo Tournament',
    opponent.userId,
    ids.leagueB
  )
  ids.standaloneDivision = await division(
    'Demo Standalone',
    visitors.userId,
    null
  )
  const regular = { division: ids.division, league: ids.league }
  await team('Hawks', regular, admin.userId)
  await team(
    'Eagles',
    { division: ids.divisionB, league: ids.leagueB },
    opponent.userId
  )
  await team('Visitors', null, visitors.userId)
  // Made by the admin under Demo Regular, which already gives them
  // authority: no direct role, as the API grants none then.
  for (const key of [...MANAGED, ...UNPLAYED]) await team(key, regular, null)
  // The admin's own team, where they play, as the account harness had it.
  ids.accountTeam = makeId('team')
  await db
    .insertInto('teams')
    .values({ id: ids.accountTeam, name: named('Demo Account Team') })
    .execute()
  await db
    .insertInto('memberships')
    .values([
      {
        id: makeId('membership'),
        user_id: admin.userId,
        team_id: ids.accountTeam,
        role: 'manager',
        is_player: true
      },
      // The child plays for Demo Comets and nowhere else.
      {
        id: makeId('membership'),
        user_id: child.userId,
        team_id: ids.Comets,
        role: 'member',
        is_player: true
      }
    ])
    .execute()
  await db
    .insertInto('division_teams')
    // The teams Demo Regular manages play in it already.
    .values({ division_id: ids.division, team_id: ids.Eagles, active: true })
    .execute()
  // Demo Foxes stays the same opponent, held by the division as a placeholder.
  await db
    .updateTable('teams')
    .set({
      kind: 'external',
      custodian_type: 'division',
      custodian_id: ids.division
    })
    .where('id', '=', ids.Foxes)
    .execute()

  for (const [key, home, away, startAt, hs, as, exhibition] of RESULTS) {
    ids[key] = makeId('game')
    await db
      .insertInto('games')
      .values({
        id: ids[key],
        home_team_id: ids[home],
        away_team_id: ids[away],
        division_id: ids.division,
        start_at: dateOf(startAt),
        venue: 'Demo Field',
        status: 'final',
        home_score: hs,
        away_score: as,
        exhibition,
        timezone: 'UTC'
      })
      .execute()
  }
  ids.game = makeId('game')
  ids.managedGame = makeId('game')
  await db
    .insertInto('games')
    .values([
      {
        id: ids.game,
        home_team_id: ids.Hawks,
        away_team_id: ids.Eagles,
        division_id: ids.division,
        start_at: dateOf(SETTINGS_GAME.startAt),
        venue: SETTINGS_GAME.venue,
        status: 'scheduled'
      },
      {
        id: ids.managedGame,
        home_team_id: ids.Hawks,
        away_team_id: ids.Comets,
        division_id: ids.division,
        start_at: dateOf(MANAGED_GAME.startAt),
        venue: MANAGED_GAME.venue,
        status: 'scheduled'
      }
    ])
    .execute()
  await db
    .insertInto('game_player_stats')
    .values({
      id: makeId('gamePlayerStats'),
      game_id: ids.hawksEagles,
      gumbo_id: await ensureGumboId(db, child.userId),
      team_id: ids.Hawks,
      pa: 4,
      ab: 3,
      h: 2,
      singles: 1,
      doubles: 1,
      bb: 1,
      pitch_bf: 6,
      pitch_outs: 6,
      pitch_h: 1,
      pitch_bb: 1,
      pitch_er: 1
    })
    .execute()
  // Demo Hawks' proposal to Demo Visitors, waiting on them: the server's
  // own proposal, as the API's POST /game-requests makes it.
  const pending = await proposeGame(
    db,
    { userId: admin.userId, isAdmin: false, scopes: [] },
    asGameProposal({
      sender: { kind: 'team', id: ids.Hawks },
      game: {
        homeTeamId: ids.Hawks,
        awayTeamId: ids.Visitors,
        divisionId: ids.division,
        startAt: dateOf(PENDING_PROPOSAL.startAt).toISOString(),
        venue: PENDING_PROPOSAL.venue,
        outsideTournament: null,
        status: 'scheduled'
      },
      idempotencyKey: `${WORLD}-pending-${nonce}`
    })
  )
  ids.pending = pending.id
  return { world: WORLD, nonce, accounts, ids }
}
