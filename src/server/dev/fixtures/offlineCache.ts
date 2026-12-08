import { makeId } from '../../../common/ids'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/**
 * The names the offline scenarios read on the phone. They carry no nonce:
 * each scenario's scorer sees only its own world's teams, and a fixed name
 * keeps the screens' goldens the same from run to run.
 */
export const OFFLINE_NAMES = {
  league: 'Offline Demo League',
  division: 'Offline Fall Demo',
  opened: 'Offline Falcons',
  unopened: 'Offline Herons',
  opponent: 'Offline Owls',
  candidates: 'Offline Bears',
  venue: 'Offline Demo Park'
}

/** The Add Existing candidate: plays for the fourth team only. */
export const OFFLINE_CANDIDATE = { first: 'Satchel', last: 'Paige' }

/** Invented rosters, with MLB players' names. */
const ROSTERS = {
  opened: [
    'Buster Posey',
    'Will Clark',
    'Matt Williams',
    'Robby Thompson',
    'Kevin Mitchell',
    'Barry Bonds',
    'Jeff Kent',
    'Rich Aurilia',
    'Hunter Pence'
  ],
  opponent: [
    'Ozzie Smith',
    'Lou Brock',
    'Bob Gibson',
    'Stan Musial',
    'Red Schoendienst',
    'Curt Flood',
    'Ted Simmons',
    'Keith Hernandez',
    'Willie McGee'
  ],
  candidates: ['Josh Gibson', 'Buck Leonard']
}

const SCORER = { first: 'Bruce', last: 'Bochy' }

/** How long the past game's video runs, in seconds. */
export const OFFLINE_VIDEO_SECONDS = 30

/**
 * What the offline cache scenarios open on a phone, then open again with
 * its traffic dropped or stalled:
 *
 * - the scorer, a member of the opened team and of a team the scenarios
 *   never open, and admin, coach and scorekeeper of the opened team, so
 *   Score Game and Set Team Rosters open;
 * - a league and its division, both on the scorer's Home, with four teams:
 *   the opened team, the unopened team, the opponent, and a fourth team
 *   whose player is the Add Existing candidate;
 * - nine players a side for the opened team and the opponent;
 * - a final game three days ago and an upcoming game in three days, the
 *   opened team at home;
 * - the row of a 30 s HEVC video on the past game. A seed has no FFmpeg or
 *   Space, so the world writes the row only (as `streaming` does); a
 *   scenario that plays it has the stack encode and upload its bytes under
 *   the same id (`playablePastVideo` in `e2e/rigs/platform/offlineSpec.ts`).
 */
export async function runOfflineCache(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'offline-cache'
  const scorer = await createAccount(context, world, 'scorer', SCORER)
  const ids: Record<string, string> = {
    league: makeId('league'),
    division: makeId('division'),
    openedTeam: makeId('team'),
    unopenedTeam: makeId('team'),
    opponentTeam: makeId('team'),
    candidatesTeam: makeId('team'),
    pastGame: makeId('game'),
    upcomingGame: makeId('game'),
    video: makeId('video')
  }
  const now = Date.now()
  const day = (offset: number): Date => {
    const at = new Date(now + offset * 86_400_000)
    // 6pm Pacific the evening before, as a weeknight game is.
    at.setUTCHours(1, 0, 0, 0)
    return at
  }
  const date = (offset: number): string =>
    new Date(now + offset * 86_400_000).toISOString().slice(0, 10)
  const pastStart = day(-3)

  await db.transaction().execute(async trx => {
    await trx
      .insertInto('leagues')
      .values({ id: ids.league, name: OFFLINE_NAMES.league })
      .execute()
    await trx
      .insertInto('divisions')
      .values({
        id: ids.division,
        league_id: ids.league,
        name: OFFLINE_NAMES.division,
        year: Number(date(0).slice(0, 4)),
        starts_on: date(-30),
        ends_on: date(90),
        timezone: 'America/Los_Angeles'
      })
      .execute()
    const teams: Array<[string, string]> = [
      [ids.openedTeam, OFFLINE_NAMES.opened],
      [ids.unopenedTeam, OFFLINE_NAMES.unopened],
      [ids.opponentTeam, OFFLINE_NAMES.opponent],
      [ids.candidatesTeam, OFFLINE_NAMES.candidates]
    ]
    await trx
      .insertInto('teams')
      .values(teams.map(([id, name]) => ({ id, name, league_id: ids.league })))
      .execute()
    await trx
      .insertInto('division_teams')
      .values(teams.map(([id]) => ({ division_id: ids.division, team_id: id })))
      .execute()

    const user = scorer.userId
    for (const teamId of [ids.openedTeam, ids.unopenedTeam]) {
      await trx
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: user,
          team_id: teamId,
          role: 'member'
        })
        .execute()
    }
    for (const role of ['admin', 'coach', 'scorekeeper'] as const) {
      await trx
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: user,
          scope_type: 'team',
          scope_id: ids.openedTeam,
          role
        })
        .execute()
    }
    await trx
      .insertInto('league_members')
      .values({
        id: makeId('leagueMember'),
        user_id: user,
        league_id: ids.league
      })
      .execute()
    await trx
      .insertInto('division_members')
      .values({
        id: makeId('divisionMember'),
        user_id: user,
        division_id: ids.division
      })
      .execute()

    const player = async (
      teamId: string,
      name: string,
      jersey: number
    ): Promise<string> => {
      const [first, ...rest] = name.split(' ')
      const userId = await insertUser(trx, {
        display_name: name,
        first_name: first,
        last_name: rest.join(' '),
        bats: 'right',
        throws: 'right'
      })
      await trx
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId,
          team_id: teamId,
          role: 'member',
          is_player: true,
          jersey: String(jersey)
        })
        .execute()
      await ensureGumboId(trx, userId)
      return userId
    }
    for (const [i, name] of ROSTERS.opened.entries())
      await player(ids.openedTeam, name, i + 1)
    for (const [i, name] of ROSTERS.opponent.entries())
      await player(ids.opponentTeam, name, i + 11)
    for (const [i, name] of ROSTERS.candidates.entries())
      await player(ids.candidatesTeam, name, i + 21)
    ids.candidate = await player(
      ids.candidatesTeam,
      `${OFFLINE_CANDIDATE.first} ${OFFLINE_CANDIDATE.last}`,
      27
    )

    const game = (
      id: string,
      start: Date,
      extra: { status: string; home_score?: number; away_score?: number }
    ): Record<string, unknown> => ({
      id,
      home_team_id: ids.openedTeam,
      away_team_id: ids.opponentTeam,
      division_id: ids.division,
      start_at: start,
      end_at: new Date(start.getTime() + 2 * 3_600_000),
      venue: OFFLINE_NAMES.venue,
      timezone: 'America/Los_Angeles',
      ...extra
    })
    await trx
      .insertInto('games')
      .values([
        game(ids.pastGame, pastStart, {
          status: 'final',
          home_score: 5,
          away_score: 3
        }),
        game(ids.upcomingGame, day(3), { status: 'scheduled' })
      ] as never)
      .execute()
  })

  await db
    .insertInto('videos')
    .values({
      id: ids.video,
      game_id: ids.pastGame,
      kind: 'program',
      title: `${OFFLINE_NAMES.opened} vs ${OFFLINE_NAMES.opponent}`,
      storage: 'spaces',
      status: 'ready',
      start_at: pastStart,
      start_at_source: 'manual',
      duration_sec: OFFLINE_VIDEO_SECONDS,
      codecs: 'hvc1',
      width: 1280,
      height: 720
    })
    .execute()

  return { world, nonce, accounts: { scorer }, ids }
}
