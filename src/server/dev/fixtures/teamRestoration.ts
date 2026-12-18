import { asGameProposal } from '../../../common/gameApprovals'
import { makeId } from '../../../common/ids'
import type { Locality } from '../../../common/locality'
import { asUserId } from '../../../common/userId'
import type { Actor } from '../../auth/sessions'
import { createGroup } from '../../groups/createGroup'
import type { MediaContext } from '../../media/mediaContext'
import { proposeGame } from '../../schedule/gameApprovals'
import { ensureGumboId } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/**
 * The restored team page's world, as `src/test/divisionGameRefinementsFixture.ts`
 * (`refinementsFixture`) built it on `src/test/groupFixtures.ts`. Those
 * producers start an in-process server and a loopback proxy, so this world
 * writes what they wrote, with their values, through the server's own
 * creation functions and the tables they fill.
 *
 * Every group's name ends in the world's nonce (`Demo Hawks 1a2b3c4d`, in
 * `ids.<key>Name`), so a scenario finds its own on a stack that holds many.
 *
 * Accounts (legacy fixture user in brackets):
 * - `admin` [101]: administers Demo League A, its Demo Regular and Demo
 *   Playoffs divisions, Demo Hawks and the division's other teams; the one who
 *   signs in.
 * - `opponentAdmin` [102]: administers Demo League B, its Demo Tournament
 *   division and Demo Eagles.
 * - `visitorsAdmin` [103]: administers Demo Standalone and Demo Visitors,
 *   the team the pending proposal asks; declines it where a scenario says.
 * - `childPlayer` [104]: a player on Demo Comets only, with a batting and
 *   pitching line for Demo Hawks in their first result.
 *
 * Demo Regular (`divisionA`) holds six teams: `teamA` (Demo Hawks), `teamB`
 * (Demo Eagles), `comets`, `owls`, `foxes` (a placeholder the division keeps,
 * shown PH) and `unscheduled` (no game at all). Five finals between them and
 * an exhibition final of Demo Hawks over Demo Visitors (`visitors`) give the
 * standings; Demo Hawks read 2–1–1. `settingsGame` (Demo Hawks against Demo
 * Eagles) and `managedGame` (Demo Hawks against Demo Comets) are scheduled;
 * `pendingId` is Demo Hawks' proposal of a game against Demo Visitors,
 * waiting on `visitorsAdmin`. The legacy dates (finals 2026-09-01 to 09-20,
 * scheduled games 10-15 to 10-18) are moved by whole weeks so 2026-10-01
 * falls on the week of the seed: the finals are in the past and the rest
 * ahead, whenever it runs.
 */

const WORLD = 'team-restoration'

const LOCALITY: Locality = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}

/** No group here has a picture, so nothing reads the media settings. */
const NO_MEDIA = {
  mediaRoot: '',
  ffmpegPath: '',
  mediaSecret: '',
  publicUrl: '',
  space: {}
} as unknown as MediaContext

const PEOPLE = {
  admin: { first: 'Babe', last: 'Ruth' },
  opponentAdmin: { first: 'Lou', last: 'Gehrig' },
  visitorsAdmin: { first: 'Mike', last: 'Trout' },
  childPlayer: { first: 'Ichiro', last: 'Suzuki' }
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
/** The legacy fixture's "now": between its finals and its scheduled games. */
const LEGACY_NOW = Date.parse('2026-10-01T00:00:00Z')

/** Home, away, start, home score, away score, exhibition. */
const RESULTS: Array<[string, string, string, number, number, boolean]> = [
  ['teamA', 'teamB', '2026-09-01T18:00:00Z', 5, 2, false],
  ['teamB', 'teamA', '2026-09-05T18:00:00Z', 4, 4, false],
  ['comets', 'teamA', '2026-09-09T18:00:00Z', 6, 1, false],
  ['owls', 'comets', '2026-09-12T18:00:00Z', 2, 7, false],
  ['foxes', 'owls', '2026-09-16T18:00:00Z', 3, 8, false],
  ['teamA', 'visitors', '2026-09-20T18:00:00Z', 7, 0, true]
]

export async function runTeamRestoration(
  context: WorldContext,
  now: () => number = Date.now
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const shift = Math.round((now() - LEGACY_NOW) / WEEK_MS) * WEEK_MS
  const dateOf = (iso: string): Date => new Date(Date.parse(iso) + shift)
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, WORLD, role, person)
  const { admin, opponentAdmin, visitorsAdmin, childPlayer } = accounts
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
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        timezone: 'UTC',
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
  await group('playoffs', admin, 'division', 'Demo Playoffs', {
    kind: 'league',
    id: leagueA
  })
  const teamA = await group('teamA', admin, 'team', 'Demo Hawks', {
    kind: 'division',
    id: divisionA
  })
  const leagueB = await group(
    'leagueB',
    opponentAdmin,
    'league',
    'Demo League B'
  )
  const divisionB = await group(
    'divisionB',
    opponentAdmin,
    'division',
    'Demo Tournament',
    { kind: 'league', id: leagueB }
  )
  const teamB = await group('teamB', opponentAdmin, 'team', 'Demo Eagles', {
    kind: 'division',
    id: divisionB
  })
  await group(
    'standaloneDivision',
    visitorsAdmin,
    'division',
    'Demo Standalone'
  )
  const visitors = await group(
    'visitors',
    visitorsAdmin,
    'team',
    'Demo Visitors'
  )
  for (const name of ['Comets', 'Owls', 'Foxes', 'Unscheduled'])
    await group(name.toLowerCase(), admin, 'team', `Demo ${name}`, {
      kind: 'division',
      id: divisionA
    })
  for (const team of [teamA, teamB, ids.comets, ids.owls, ids.foxes])
    await db
      .insertInto('division_teams')
      .values({ division_id: divisionA, team_id: team, active: true })
      .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
      .execute()
  await db
    .insertInto('division_teams')
    .values({ division_id: divisionA, team_id: ids.unscheduled, active: true })
    .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
    .execute()
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: childPlayer.userId,
      team_id: ids.comets,
      role: 'member',
      is_player: true
    })
    .execute()
  // Demo Foxes stays the same opponent, now a placeholder the division keeps.
  await db
    .updateTable('teams')
    .set({
      kind: 'external',
      custodian_type: 'division',
      custodian_id: divisionA
    })
    .where('id', '=', ids.foxes)
    .execute()

  const results: string[] = []
  for (const [
    home,
    away,
    startAt,
    homeScore,
    awayScore,
    exhibition
  ] of RESULTS) {
    const id = makeId('game')
    results.push(id)
    await db
      .insertInto('games')
      .values({
        id,
        home_team_id: ids[home],
        away_team_id: ids[away],
        division_id: divisionA,
        start_at: dateOf(startAt),
        venue: 'Demo Field',
        status: 'final',
        home_score: homeScore,
        away_score: awayScore,
        exhibition,
        timezone: 'UTC'
      })
      .execute()
  }
  const settingsGame = makeId('game')
  const managedGame = makeId('game')
  await db
    .insertInto('games')
    .values([
      {
        id: settingsGame,
        home_team_id: teamA,
        away_team_id: teamB,
        division_id: divisionA,
        start_at: dateOf('2026-10-15T18:30:00Z'),
        venue: 'Demo Field',
        status: 'scheduled'
      },
      {
        id: managedGame,
        home_team_id: teamA,
        away_team_id: ids.comets,
        division_id: divisionA,
        start_at: dateOf('2026-10-16T18:30:00Z'),
        venue: 'Demo Managed Field',
        status: 'scheduled'
      }
    ])
    .execute()
  await db
    .insertInto('game_player_stats')
    .values({
      id: makeId('gamePlayerStats'),
      game_id: results[0],
      gumbo_id: await ensureGumboId(db, asUserId(childPlayer.userId)),
      team_id: teamA,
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
  // Demo Hawks ask Demo Visitors for a game; their admin has not answered.
  const pending = await proposeGame(
    db,
    actorOf(admin),
    asGameProposal({
      sender: { kind: 'team', id: teamA },
      game: {
        homeTeamId: teamA,
        awayTeamId: visitors,
        divisionId: divisionA,
        startAt: dateOf('2026-10-18T18:00:00Z').toISOString(),
        venue: 'Demo Practice Field',
        outsideTournament: null,
        status: 'scheduled'
      },
      idempotencyKey: `${WORLD}-${nonce}-pending`
    })
  )
  if (pending.status !== 'pending')
    throw new Error(`${WORLD}: the proposal to Demo Visitors is not pending`)

  return {
    world: WORLD,
    nonce,
    accounts,
    ids: {
      ...ids,
      settingsGame,
      managedGame,
      pendingId: pending.id,
      firstResult: results[0]
    }
  }
}
