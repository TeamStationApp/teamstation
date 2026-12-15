import { expect } from 'chai'
import { describe, it } from 'mocha'

import { gameStatLines } from '../../server/stats/gumboStats'
import { after, F, game, TEAMS } from '../../test/scoringGames'
import { rulesForGame } from '../gameRules/forGame'
import { PRESETS } from '../gameRules/presets'
import { gumboViolations } from '../gumbo/validate'
import type { GumboPlay } from '../gumboPlay'
import type { ScoringAction } from './actions'
import { applyAction } from './apply'
import { foldPlay } from './gumbo'
import { nextDecision } from './rules'
import {
  asGameSetup,
  type GamePlay,
  type GameState,
  SELF_PITCH,
  SELF_PITCH_ID,
  setupOf
} from './state'

/**
 * A team pitching to itself: under iPride C the home side may put the
 * self-pitch stand-in at P. Its runners are charged to the team, whose Team
 * line takes their runs, and nobody's pitching line is built for it.
 */
const IPRIDE_C = rulesForGame({
  homeRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules },
  awayRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules }
})

function ipride(): GameState {
  const state = game()
  state.gameData.rules = IPRIDE_C
  return state
}

const toMound = (player: number): ScoringAction => ({
  type: 'lineup',
  kind: 'position',
  side: 'home',
  position: 'P',
  player
})
const selfPitch = toMound(SELF_PITCH_ID)
const ball: ScoringAction = { type: 'pitch', call: 'B' }
const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
const single: ScoringAction[] = [
  { type: 'ballInPlay', contact: 'swing', fielder: F.CF },
  { type: 'result', eventType: 'single' }
]
const scores = (runner: number): ScoringAction => ({
  type: 'runnerMovement',
  runner,
  to: 'home'
})

/** Balls until the batter walks, under whatever count the rules start. */
function walked(state: GameState): GameState {
  let next = state
  while (nextDecision(next) !== 'close') next = after(next, ball)
  return next
}

/** Every runner entry, the current play's last. */
function runners(state: GameState): GamePlay['runners'] {
  const { allPlays, currentPlay } = state.liveData.plays
  return [...allPlays, ...(currentPlay == null ? [] : [currentPlay])].flatMap(
    play => play.runners
  )
}

/** Every completed play as the server stores it. */
function stored(state: GameState): GumboPlay[] {
  return state.liveData.plays.allPlays.map(play =>
    foldPlay(state, play, { setupBefore: setupOf(state), actions: [] })
  )
}

/** The home side to itself; the first batter walks, the second singles him in. */
function selfPitched(): { states: GameState[]; state: GameState } {
  const states: GameState[] = []
  const step = (state: GameState): GameState => {
    states.push(state)
    return state
  }
  let state = step(after(ipride(), selfPitch))
  state = step(walked(state))
  state = step(after(state, close))
  state = step(after(state, ...single))
  state = step(after(state, scores(1)))
  state = step(after(state, close))
  return { states, state }
}

describe('a team pitching to itself', function () {
  it("puts the stand-in at P with the fielding side's position action", function () {
    const state = after(ipride(), selfPitch)
    expect(state.liveData.boxscore.teams.home.defense.P).equals(SELF_PITCH_ID)
    expect(state.liveData.linescore.defense.P).deep.equals(SELF_PITCH)
    expect(state.liveData.plays.currentPlay!.matchup.pitcher).deep.equals(
      SELF_PITCH
    )
  })

  it('charges each runner who reached against it to the team, with no pitcher, after every action', function () {
    const { states, state } = selfPitched()
    expect(state.liveData.linescore.teams.away.runs).equals(1)
    const entries = runners(state)
    // The walk, the lead runner forced to second, the single, the run.
    expect(entries.map(entry => entry.details.runner.id)).deep.equals([
      1, 1, 2, 1
    ])
    for (const entry of entries)
      expect(entry.details).includes({
        responsiblePitcher: null,
        chargedToTeam: true
      })
    // `keepCharges` runs after each action; none puts the stand-in back.
    for (const each of states)
      for (const entry of runners(each))
        expect(entry.details).includes({
          responsiblePitcher: null,
          chargedToTeam: true
        })
  })

  it('stores Gumbo that builds a Team line for its run and no pitching line', function () {
    const plays = stored(selfPitched().state)
    for (const play of plays) expect(gumboViolations(play)).deep.equals([])
    const known = new Set(Array.from({ length: 18 }, (_, i) => i + 1))
    const result = gameStatLines(
      plays,
      { homeTeamId: TEAMS.home.id, awayTeamId: TEAMS.away.id },
      known
    )
    if (result.kind !== 'lines') throw new Error(result.detail)
    for (const line of result.lines.filter(
      line => line.teamId === TEAMS.home.id
    ))
      expect(line).includes({
        pitch_bf: 0,
        pitch_bb: 0,
        pitch_h: 0,
        pitch_r: 0
      })
    expect(result.teamLines).to.have.length(1)
    expect(result.teamLines![0]).includes({
      teamId: TEAMS.home.id,
      pitch_r: 1
    })
  })

  it('leaves a runner who reached against a real pitcher charged to him when the stand-in takes over', function () {
    let state = after(walked(ipride()), close, selfPitch)
    state = after(state, ...single, scores(1), close)
    const [walk, forced, hit, scored] = runners(state)
    for (const entry of [walk, forced, scored]) {
      expect(entry.details.runner.id).equals(1)
      expect(entry.details.responsiblePitcher!.id).equals(F.P)
      expect(entry.details).not.have.property('chargedToTeam')
    }
    expect(scored.movement.runScored).equals(true)
    expect(hit.details.runner.id).equals(2)
    expect(hit.details).includes({
      responsiblePitcher: null,
      chargedToTeam: true
    })
  })

  it('counts no pitches for it', function () {
    const state = selfPitched().state
    const counts = state.liveData.boxscore.teams.home.pitchCounts
    expect(counts).not.have.property(String(SELF_PITCH_ID))
    expect(() => asGameSetup(setupOf(state))).not.throw()
  })

  it('is refused on a Baseball game, as a player not on the team is', function () {
    const stranger = applyAction(game(), toMound(1)).problems
    const stand = applyAction(game(), selfPitch).problems
    expect(stranger).to.have.length(1)
    expect(stand).deep.equals(stranger)
  })

  it('writes runners against a real pitcher as before, with no chargedToTeam', function () {
    let state = walked(ipride())
    state = after(state, close, ...single, scores(1), close)
    const entries = runners(state)
    expect(entries).to.have.length(4)
    for (const entry of entries) {
      expect(entry.details.responsiblePitcher!.id).equals(F.P)
      expect(entry.details).not.have.property('chargedToTeam')
    }
    for (const play of stored(state))
      for (const runner of play.runners ?? [])
        expect(runner.details).not.have.property('chargedToTeam')
  })
})
