import { asPostEventsBody } from '../../../common/gumboPlay'
import { makeId } from '../../../common/ids'
import type { ScoringAction } from '../../../common/scoring/actions'
import type { StoredGame } from '../../../common/scoring/session'
import type { GameSetup } from '../../../common/scoring/state'
import { withoutNames } from '../../../common/scoring/storedNames'
import {
  AWAY_PLAYERS,
  HOME_PLAYERS,
  type Player,
  REPLAY_TEAMS,
  replaySetup,
  scored
} from '../../../test/replayGameFixture'
import { postGamePlays } from '../../events/postPlays'
import { drain } from '../../statsBuilder/builder'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import type { WorldContext } from './accounts'

/**
 * Who plays, in the replay game's roster order, whose positions they take:
 * public names of long ago, so none is anybody's in another world's game.
 */
const HOME_NAMES = [
  'Honus Wagner',
  'Lou Gehrig',
  'Ted Williams',
  'Yogi Berra',
  'Brooks Robinson',
  'Hank Aaron',
  'Rogers Hornsby',
  'Willie Mays',
  'Babe Ruth',
  'Satchel Paige'
]
const AWAY_NAMES = [
  'Ty Cobb',
  'Mel Ott',
  'Jimmie Foxx',
  'Nap Lajoie',
  'Arky Vaughan',
  'Pie Traynor',
  'Bill Dickey',
  'Tris Speaker',
  'Cy Young',
  'Joe Jackson',
  'Lefty Grove'
]
/** Ruth, who pitches for the home side and bats third. */
const TWO_WAY = 8

const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
const pitches = (calls: string): ScoringAction[] =>
  Array.from(calls, call => ({
    type: 'pitch',
    call: call as 'B' | 'C' | 'S'
  }))
const strikeout: ScoringAction[] = [...pitches('SSS'), close]
const lineDrive = (
  eventType: 'single' | 'double',
  fielder: number
): ScoringAction[] => [
  {
    type: 'ballInPlay',
    contact: 'swing',
    launchAngle: 12,
    location: eventType === 'double' ? { x: -50, z: -88 } : { x: 5, z: -80 },
    fielder
  },
  { type: 'result', eventType }
]

/**
 * Three innings, 1–1 and still in progress. Each side doubles, then singles
 * the runner home; everybody else strikes out but Ruth, who walks with a
 * runner on second in the 3rd. So, with a runner in scoring position, Ruth
 * bats 1 for 1 with a walk and an RBI, the batter before him 0 for 2, and
 * Ruth pitches to four batters: a single, then three strikeouts, Ott having
 * stolen second after the first pitch to the first of them. That pitch is not
 * one with a runner there, so his are 11 in all.
 */
function actions(setup: GameSetup): ScoringAction[] {
  const away = setup.sides.away.players
  const home = setup.sides.home.players
  return [
    // Top of the 1st: Cobb doubles, Ott singles him home and steals second.
    ...pitches('C'),
    ...lineDrive('double', home[2]),
    close,
    ...pitches('B'),
    ...lineDrive('single', home[7]),
    { type: 'runnerMovement', runner: away[0], to: 'home', reason: 'Advance' },
    close,
    ...pitches('B'),
    { type: 'baseRunning', kind: 'steal', runner: away[1], to: '2B' },
    ...strikeout,
    ...strikeout,
    ...strikeout,
    // Bottom of the 1st: Wagner doubles, and Ruth singles him home.
    ...pitches('C'),
    ...lineDrive('double', away[0]),
    close,
    ...strikeout,
    ...pitches('CB'),
    ...lineDrive('single', away[7]),
    { type: 'runnerMovement', runner: home[0], to: 'home', reason: 'Advance' },
    close,
    ...strikeout,
    ...strikeout,
    // The 2nd, and the top of the 3rd: nobody reaches.
    ...Array.from({ length: 9 }, () => strikeout).flat(),
    // Bottom of the 3rd: Wagner doubles again, and Ruth walks.
    ...strikeout,
    ...pitches('C'),
    ...lineDrive('double', away[0]),
    close,
    ...strikeout,
    ...pitches('BBBB'),
    close,
    ...strikeout
  ]
}

/**
 * Two teams of their own, in a division of their own, and one game between
 * them with batters up for both sides with a runner in scoring position, so
 * no other table of the world changes.
 */
export async function seedScoringPosition(
  context: WorldContext
): Promise<Record<string, string>> {
  const { db, nonce } = context
  const ids = {
    rispDivision: makeId('division'),
    rispTeam: makeId('team'),
    rispOpponent: makeId('team'),
    rispGame: makeId('game')
  }
  await db
    .insertInto('divisions')
    .values({
      id: ids.rispDivision,
      name: 'Autumn 2026',
      year: 2026,
      starts_on: '2026-09-01',
      ends_on: '2026-11-30'
    })
    .execute()
  const userIds = new Map<Player, string>()
  const gumboIds = new Map<Player, number>()
  for (const [teamId, team, players, names] of [
    [ids.rispOpponent, 'Otters', AWAY_PLAYERS, AWAY_NAMES],
    [ids.rispTeam, 'Comets', HOME_PLAYERS, HOME_NAMES]
  ] as const) {
    await db
      .insertInto('teams')
      .values({ id: teamId, name: `${team} ${nonce}` })
      .execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: ids.rispDivision, team_id: teamId })
      .execute()
    for (const [index, player] of players.entries()) {
      const [first, last] = names[index].split(' ')
      const userId = await insertUser(db, {
        display_name: names[index],
        first_name: first,
        last_name: last,
        bats: 'right',
        throws: 'right'
      })
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId,
          team_id: teamId,
          role: 'member',
          is_player: true
        })
        .execute()
      userIds.set(player, userId)
      gumboIds.set(player, await ensureGumboId(db, userId))
    }
  }
  await db
    .insertInto('games')
    .values({
      id: ids.rispGame,
      home_team_id: ids.rispTeam,
      away_team_id: ids.rispOpponent,
      division_id: ids.rispDivision,
      start_at: new Date('2026-10-03T17:00:00Z'),
      venue: 'Comet Field',
      status: 'scheduled'
    })
    .execute()

  const setup = replaySetup(player => gumboIds.get(player)!)
  const order = setup.sides.home.battingOrder
  order.splice(2, 0, ...order.splice(TWO_WAY, 1))
  const game = JSON.parse(
    JSON.stringify(await scored(actions(setup), setup))
      .replaceAll(REPLAY_TEAMS.away.id, ids.rispOpponent)
      .replaceAll(REPLAY_TEAMS.home.id, ids.rispTeam)
  ) as StoredGame
  await postGamePlays(
    db,
    ids.rispGame,
    asPostEventsBody({
      plays: game.plays.map(play => withoutNames(play)),
      currentPlay:
        game.currentPlay == null
          ? game.currentPlay
          : withoutNames(game.currentPlay),
      mode: 'live',
      source: { system: 'teamstation' }
    }),
    undefined,
    undefined,
    { answer: 'all' }
  )
  await drain(db, () => new Date())
  return { ...ids, twoWay: userIds.get(HOME_PLAYERS[TWO_WAY])! }
}
