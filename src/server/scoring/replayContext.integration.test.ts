import { expect } from 'chai'
import { before, describe, it } from 'mocha'

import type { GameRulesForGame } from '../../common/gameRules/forGame'
import type { GumboPlay } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import type { ScoringAction } from '../../common/scoring/actions'
import { documentOf } from '../../common/scoring/document'
import {
  freshGame,
  newSetup,
  type RosterPlayer
} from '../../common/scoring/lineup'
import { nextDecision } from '../../common/scoring/rules'
import { type GameSetup, setupOf } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { after as afterActions, ball, close } from '../../test/scoringGames'
import { softballGame } from '../../test/softballRules'
import { statsDatabase } from '../../test/statsDatabase'
import { lineupContext } from '../events/teamLineups'
import { loadGameRules } from '../gameRules/loadGameRules'
import { lockGameRules, releaseGameRules } from '../gameRules/lock'
import { startingContext } from '../routes/lineups'
import { gameStatistics } from './gameStatistics'
import { contextOf, contextParts } from './replayContext'

/** `statsDatabase`'s game and its two teams, in a division of no league. */
const GAME_ID = 'gam_demo'
const DIVISION = 'sea_demo'
const LEAGUE = 'lea_replay_rules'
const GAME = { home_team_id: 'tem_home', away_team_id: 'tem_away' }
const TEAMS = {
  away: { id: 'tem_away', name: 'Demo Owls', logoUrl: null },
  home: { id: 'tem_home', name: 'Demo Hawks', logoUrl: null }
}

/** Nine players a side, each with an account, so a stored play may name them. */
const minted = Array.from({ length: 18 }, () => mintUserId(() => false))
const roster = (from: number): RosterPlayer[] =>
  minted.slice(from, from + 9).map((user, i) => ({
    userId: userIdOfGumbo(user.userId),
    gumboId: user.userId,
    shortName: `Player ${i + 1}`,
    jersey: String(i + 1)
  }))

/** Plays the actions from a fresh game under `rules`, closing a decided play. */
function stored(
  rules: GameRulesForGame,
  actions: ScoringAction[]
): { play: GumboPlay; setup: GameSetup } {
  const start = freshGame(
    GAME_ID,
    TEAMS,
    newSetup(TEAMS, { away: roster(0), home: roster(9) }, false, rules.rules),
    undefined,
    rules
  )
  const taken = [...actions]
  let state = afterActions(start, ...taken)
  if (nextDecision(state) === 'close') {
    state = afterActions(state, close)
    taken.push(close)
  }
  const [first] = state.liveData.plays.allPlays
  const setup = setupOf(start)
  return {
    play: documentOf(state, first, { setupBefore: setup, actions: taken }),
    setup
  }
}

describe('the rules a game is replayed under', function () {
  this.timeout(60000)
  const fixture = statsDatabase('replay_context')
  let rules: GameRulesForGame

  before(async function () {
    await insertFixtureUsers(
      fixture.db,
      minted.map((user, i) => ({
        id: user.userId,
        legacyId: user.legacyId,
        display_name: `Demo Player ${i + 1}`
      }))
    )
    // The game's division joins an iPride league, ten fielders.
    await fixture.db
      .insertInto('leagues')
      .values({
        id: LEAGUE,
        name: 'Demo Rules League',
        game_rules: JSON.stringify({ set: 'ipride', homeRunLimit: 1 })
      })
      .execute()
    await fixture.db
      .updateTable('divisions')
      .set({ league_id: LEAGUE })
      .where('id', '=', DIVISION)
      .execute()
    rules = await loadGameRules(fixture.db, GAME_ID)
    expect(rules).deep.equals(softballGame({ homeRunLimit: 1 }))
  })

  it('carries the game’s rules in the context of a game with a stored record', async function () {
    const { play, setup } = stored(rules, [ball, ball, ball, ball])
    const context = await contextOf(fixture.db, GAME_ID, GAME, {
      plays: [play],
      currentPlay: null
    })
    expect(context).not.equals(null)
    expect(context!.gamePk).equals(GAME_ID)
    expect(context!.setup.sides).deep.equals(setup.sides)
    expect(context!.rules).deep.equals(rules)
  })

  it('reads the game’s rules among the parts of a context', async function () {
    const parts = await contextParts(fixture.db, GAME_ID, GAME)
    expect(parts.rules).deep.equals(rules)
    expect(parts.teams.home.id).equals('tem_home')
    expect(parts.teams.away.id).equals('tem_away')
  })

  it('has no context for a game with no record', async function () {
    expect(
      await contextOf(fixture.db, GAME_ID, GAME, {
        plays: [],
        currentPlay: null
      })
    ).equals(null)
  })

  it('carries the game’s rules in the lineup and starting contexts', async function () {
    const lineup = await lineupContext(fixture.db, { id: GAME_ID, ...GAME })
    expect(lineup.gamePk).equals(GAME_ID)
    expect(lineup.rules).deep.equals(rules)
    const starting = await startingContext(
      fixture.db,
      GAME_ID,
      GAME,
      () => true
    )
    expect(starting.gamePk).equals(GAME_ID)
    expect(starting.rules).deep.equals(rules)
  })

  it('keeps the short fielder of a ten-fielder game’s default lineup in its starting setup', async function () {
    const players = Array.from({ length: 10 }, () => mintUserId(() => false))
    await insertFixtureUsers(
      fixture.db,
      players.map((user, i) => ({
        id: user.userId,
        legacyId: user.legacyId,
        display_name: `Demo Fielder ${i + 1}`
      }))
    )
    await fixture.db
      .insertInto('memberships')
      .values(
        players.map((user, i) => ({
          id: makeId('membership'),
          user_id: userIdOfGumbo(user.userId),
          team_id: 'tem_home',
          role: 'member' as const,
          is_player: true,
          jersey: String(i + 1)
        }))
      )
      .execute()
    const person = (i: number): { gumboId: number; jersey: string } => ({
      gumboId: players[i].userId,
      jersey: String(i + 1)
    })
    const positions = [
      'P',
      'C',
      '1B',
      '2B',
      'SS',
      '3B',
      'LF',
      'CF',
      'RF',
      'SF'
    ] as const
    await fixture.db
      .updateTable('teams')
      .set({
        default_lineup: JSON.stringify({
          lineup: {
            batters: players.map((_, i) => person(i)),
            defense: Object.fromEntries(
              positions.map((position, i) => [position, person(i)])
            )
          },
          fromGameId: null,
          setAt: '2026-04-01T18:00:00.000Z'
        })
      })
      .where('id', '=', 'tem_home')
      .execute()
    const starting = await startingContext(
      fixture.db,
      GAME_ID,
      GAME,
      () => true
    )
    const home = starting.setup.sides.home
    expect(home.defense.SF).equals(players[9].userId)
    expect(home.battingOrder).deep.equals(players.map(user => user.userId))
  })

  it('folds the playback statistics with the game’s rules', async function () {
    // A fly ball the short fielder catches: an out with ten fielders, and
    // no play at all with nine.
    const { play } = stored(rules, [
      { type: 'ballInPlay', contact: 'swing', fielder: 'SF' },
      { type: 'result', eventType: 'field_out', outBy: 'catch' }
    ])
    await fixture.db
      .insertInto('events')
      .values({
        id: makeId('event'),
        gameId: GAME_ID,
        battingTeamId: 'tem_away',
        gumbo: JSON.stringify(play)
      })
      .execute()
    const statistics = await gameStatistics(fixture.db, GAME_ID)
    const last = statistics.boxes.at(-1)?.box
    expect(last).not.equals(undefined)
    expect(last!.home.pitching.map(line => line.outs)).deep.equals([1])
  })

  it('carries a locked game’s rules after its league changes', async function () {
    const locked = await lockGameRules(fixture.db, GAME_ID, null)
    expect(locked).deep.equals(rules)
    await fixture.db
      .updateTable('leagues')
      .set({ game_rules: JSON.stringify({ set: 'ipride', homeRunLimit: 5 }) })
      .where('id', '=', LEAGUE)
      .execute()
    try {
      expect((await contextParts(fixture.db, GAME_ID, GAME)).rules).deep.equals(
        locked
      )
      expect(
        (await lineupContext(fixture.db, { id: GAME_ID, ...GAME })).rules
      ).deep.equals(locked)
      expect(
        (await startingContext(fixture.db, GAME_ID, GAME, () => true)).rules
      ).deep.equals(locked)
      // Released, the game reads its league's new rules.
      await releaseGameRules(fixture.db, GAME_ID)
      expect((await contextParts(fixture.db, GAME_ID, GAME)).rules).deep.equals(
        softballGame({ homeRunLimit: 5 })
      )
    } finally {
      await fixture.db
        .updateTable('leagues')
        .set({ game_rules: JSON.stringify({ set: 'ipride', homeRunLimit: 1 }) })
        .where('id', '=', LEAGUE)
        .execute()
    }
  })
})
