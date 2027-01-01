import { expect } from 'chai'
import { describe, it } from 'mocha'

import { MemoryStore } from '../../test/replayGameFixture'
import { after, ball, F, game, strike, TEAMS } from '../../test/scoringGames'
import { softballGame } from '../../test/softballRules'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../gameRules/forGame'
import type { Unrostered } from '../unroster'
import { keyterms, promptContext, type ScoringAction } from './actions'
import { applyAction } from './apply'
import { freshGame, withAllowedSpots } from './lineup'
import { lineupOf, reconcileShownLineup, SELF_PITCHER } from './lineupHistory'
import {
  appearedIn,
  reconcileRoster,
  type ScoringRosterEntry
} from './rosterAvailability'
import { applyRosterCommands, rosterSituation } from './rosterCommands'
import { currentSetupError } from './rules'
import { ScoringSession } from './session'
import {
  EMPTY_SPOT,
  type GameState,
  isSelfPitch,
  lineupsOf,
  SELF_PITCH,
  SELF_PITCH_ID,
  setupOf
} from './state'

/**
 * A team pitching to itself is kept by every read of a lineup that carries
 * it, named "Team" where it is shown, and never taken for a person. Under
 * Baseball's rules a saved one gives way to an empty P.
 */
const IPRIDE = softballGame({ homeRunLimit: 1 })

const fresh = (rules: GameRulesForGame = IPRIDE): GameState =>
  freshGame('g1', TEAMS, setupOf(game()), undefined, rules)

const roster = (start: number, count = 9): ScoringRosterEntry[] =>
  Array.from({ length: count }, (_, i) => ({
    gumboId: start + i,
    isPlayer: true,
    shortName: `Player ${i + 1}`,
    jersey: String(i + 1),
    positions: [],
    bats: 'right',
    throws: null
  }))

/** The home side to itself, as the scoring screen's lineup save puts it. */
function selfPitchRoster(state: GameState): ScoringAction {
  const setup = setupOf(state)
  setup.sides.home.defense.P = SELF_PITCH_ID
  return { type: 'lineup', kind: 'roster', side: 'home', setup }
}
const pitching = (): GameState => after(fresh(), selfPitchRoster(fresh()))

const homeP = (state: GameState): number | null | undefined =>
  state.liveData.boxscore.teams.home.defense.P

async function opened(
  store: MemoryStore,
  rules: GameRulesForGame = IPRIDE,
  unrostered: Unrostered = { away: [], home: [] },
  home: ScoringRosterEntry[] = roster(10)
): Promise<ScoringSession> {
  return await ScoringSession.open(
    store,
    'g1',
    { gamePk: 'g1', teams: TEAMS, setup: setupOf(game()), rules },
    {
      setTimer: () => null,
      clearTimer: () => undefined,
      reconcileSetup: (setup, state) =>
        reconcileRoster(
          setup,
          TEAMS,
          { away: roster(1), home },
          { away: [], home: [] },
          unrostered,
          appearedIn(state)
        )
    }
  )
}

function apply(session: ScoringSession, ...actions: ScoringAction[]): void {
  for (const action of actions)
    expect(session.apply(action).problems, JSON.stringify(action)).deep.equals(
      []
    )
}

describe('a team pitching to itself is kept', function () {
  it('through a save, a reopened game and an Undo', async function () {
    const store = new MemoryStore()
    const session = await opened(store)
    apply(session, selfPitchRoster(session.state), ball)
    await session.flush()
    const again = await opened(store)
    expect(again.problem).equals(null)
    expect(homeP(again.state)).equals(SELF_PITCH_ID)
    expect(again.state.liveData.linescore.defense.P).deep.equals(SELF_PITCH)
    apply(again, strike)
    expect(again.undo().problems).deep.equals([])
    expect(homeP(again.state)).equals(SELF_PITCH_ID)
    expect(again.state.liveData.linescore.balls).equals(
      session.state.liveData.linescore.balls
    )
  })

  it('when a player is switched off for the game, or has left the team', async function () {
    const store = new MemoryStore()
    const session = await opened(store)
    apply(session, selfPitchRoster(session.state))
    await session.flush()
    for (const reader of [
      await opened(store, IPRIDE, { away: [], home: [F.RF] }),
      await opened(store, IPRIDE, undefined, roster(10, 8))
    ]) {
      const team = reader.state.liveData.boxscore.teams.home
      expect(team.defense.P).equals(SELF_PITCH_ID)
      expect(team.defense.RF).equals(null)
      expect(team.players).not.includes(F.RF)
      expect(team.players).not.includes(SELF_PITCH_ID)
    }
  })

  it('in a shown lineup that is taken, as nobody of the roster', function () {
    const start = fresh()
    const blind: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(start),
      unseen: ['home']
    }
    const held = after(start, blind)
    const shown: ScoringAction = {
      ...(selfPitchRoster(held) as Extract<ScoringAction, { type: 'lineup' }>),
      confirmed: ['home'],
      shown: true
    }
    const taken = reconcileShownLineup(shown, [blind], held)
    if (taken?.type !== 'lineup' || taken.setup == null)
      throw new Error('Expected the shown lineup')
    expect(taken.setup.sides.home.defense.P).equals(SELF_PITCH_ID)
    expect(taken.setup.sides.home.defense.C).equals(F.C)
    expect(taken.setup.sides.home.players).not.includes(SELF_PITCH_ID)
    expect(applyAction(held, taken).problems).deep.equals([])
  })

  it('in the lineups answer, as "Team" with no id', function () {
    const state = pitching()
    const lineup = lineupOf(lineupsOf(state), 'home', state.gameData.players)
    expect(lineup.defense.P).deep.equals({
      gumboId: null,
      name: 'Team',
      jersey: ''
    })
    expect(lineup.defense.P).not.equals(SELF_PITCHER)
    expect(lineup.defense.C?.gumboId).equals(F.C)
  })
})

describe('a team pitching to itself is no person', function () {
  it('a player said to pitch replaces it, and nobody comes off the field', function () {
    const state = pitching()
    const result = applyRosterCommands(
      state,
      [
        {
          type: 'setPositions',
          side: 'home',
          places: [{ player: F.P, position: 'P' }]
        }
      ],
      rosterSituation(state)
    )
    if ('problem' in result) throw new Error(result.problem)
    expect(homeP(result.draft)).equals(F.P)
    expect(result.lines).deep.equals(['Player 1. to P'])
  })

  it('dictation is told "Team", with no tag, and listens for no such name', function () {
    const state = pitching()
    const told = promptContext(state)
    expect(told).includes('Pitcher: Team.')
    expect(told).includes('Fielders: P Team, C Player 2.')
    expect(keyterms(state)).not.includes('Team')
    expect(keyterms(state, 'home')).not.includes('Team')
  })

  it('is told from every player and from an empty place', function () {
    expect(isSelfPitch(SELF_PITCH_ID)).equals(true)
    for (const id of [F.P, EMPTY_SPOT, null, undefined])
      expect(isSelfPitch(id)).equals(false)
  })
})

describe('a team pitching to itself under rules changed to Baseball', function () {
  it('leaves P empty, and the game asks for a pitcher and goes on', async function () {
    const store = new MemoryStore()
    const session = await opened(store)
    apply(session, selfPitchRoster(session.state))
    await session.flush()
    const reopened = await opened(store, BASEBALL_GAME_RULES)
    expect(reopened.problem).equals(null)
    expect(homeP(reopened.state)).equals(null)
    expect(currentSetupError(reopened.state)).equals('Missing pitcher')
    apply(
      reopened,
      {
        type: 'lineup',
        kind: 'position',
        side: 'home',
        position: 'P',
        player: F.P
      },
      ball
    )
    expect(reopened.state.liveData.linescore.balls).equals(1)
    await reopened.flush()
    expect(homeP((await opened(store, BASEBALL_GAME_RULES)).state)).equals(F.P)
  })

  it('is taken off each side alone, whatever else the side holds', function () {
    const { sides } = setupOf(pitching())
    const cleared = withAllowedSpots(sides, BASEBALL_GAME_RULES)
    expect(cleared.home.defense).deep.equals({
      ...sides.home.defense,
      P: null
    })
    expect(cleared.away).equals(sides.away)
    expect(withAllowedSpots(sides, IPRIDE)).deep.equals(sides)
  })
})
