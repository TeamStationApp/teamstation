import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import type { GumboPlay } from '../../common/gumboPlay'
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
import { after as afterActions, ball, close } from '../../test/scoringGames'
import { statsDatabase } from '../../test/statsDatabase'
import { lineupContext } from '../events/teamLineups'
import { startingContext } from '../routes/lineups'
import { contextOf, contextParts } from './replayContext'

/** `statsDatabase`'s game and its two teams. */
const GAME_ID = 'gam_demo'
const GAME = { home_team_id: 'tem_home', away_team_id: 'tem_away' }
const TEAMS = {
  away: { id: 'tem_away', name: 'Demo Owls', logoUrl: null },
  home: { id: 'tem_home', name: 'Demo Hawks', logoUrl: null }
}

function roster(start: number): RosterPlayer[] {
  return Array.from({ length: 9 }, (_, i) => ({
    userId: userIdOfGumbo(start + i),
    gumboId: start + i,
    shortName: `Player ${i + 1}`,
    jersey: String(i + 1)
  }))
}

/** A walk, stored as the scoring screen stores it: with its record. */
function storedWalk(): { play: GumboPlay; setup: GameSetup } {
  const start = freshGame(
    GAME_ID,
    TEAMS,
    newSetup(TEAMS, { away: roster(1), home: roster(10) }),
    undefined,
    BASEBALL_GAME_RULES
  )
  const actions: ScoringAction[] = [ball, ball, ball, ball]
  let state = afterActions(start, ...actions)
  if (nextDecision(state) === 'close') {
    state = afterActions(state, close)
    actions.push(close)
  }
  const [walk] = state.liveData.plays.allPlays
  const setup = setupOf(start)
  return {
    play: documentOf(state, walk, { setupBefore: setup, actions }),
    setup
  }
}

describe('the rules a game is replayed under', function () {
  this.timeout(60000)
  const fixture = statsDatabase('replay_context')

  it('carries baseball rules in the context of a game with a stored record', async function () {
    const { play, setup } = storedWalk()
    const context = await contextOf(fixture.db, GAME_ID, GAME, {
      plays: [play],
      currentPlay: null
    })
    expect(context).not.equals(null)
    expect(context!.gamePk).equals(GAME_ID)
    expect(context!.setup.sides).deep.equals(setup.sides)
    expect(context!.rules).deep.equals(BASEBALL_GAME_RULES)
  })

  it('reads baseball rules among the parts of a context', async function () {
    const parts = await contextParts(fixture.db, GAME_ID, GAME)
    expect(parts.rules).deep.equals(BASEBALL_GAME_RULES)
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

  it('carries baseball rules in the lineup and starting contexts', async function () {
    const lineup = await lineupContext(fixture.db, { id: GAME_ID, ...GAME })
    expect(lineup.gamePk).equals(GAME_ID)
    expect(lineup.rules).deep.equals(BASEBALL_GAME_RULES)
    const starting = await startingContext(
      fixture.db,
      GAME_ID,
      GAME,
      () => true
    )
    expect(starting.gamePk).equals(GAME_ID)
    expect(starting.rules).deep.equals(BASEBALL_GAME_RULES)
  })
})
