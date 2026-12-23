import { expect } from 'chai'
import { describe, it } from 'mocha'

import { gameStatLines } from '../../server/stats/gumboStats'
import {
  after,
  ball,
  bases,
  close,
  endHalf,
  F,
  game,
  play,
  strike
} from '../../test/scoringGames'
import { BASEBALL_GAME_RULES, rulesForGame } from '../gameRules/forGame'
import { type PresetId, PRESETS } from '../gameRules/presets'
import type { GameRules } from '../gameRules/types'
import { gumboViolations } from '../gumbo/validate'
import { replayBoxScore } from '../replay/replayBoxScore'
import type { ScoringAction } from './actions'
import { applyAction } from './apply'
import {
  asksAboutTie,
  extraInningRunnerOf,
  halfUnbegun,
  regulationState,
  runAheadReached
} from './gameLength'
import type { GameRulesForGame } from './gameRules'
import {
  foldCurrentPlay,
  foldPlay,
  replayPlays,
  type Segment,
  segmentAfter
} from './gumbo'
import { nextDecision } from './rules'
import {
  asGameState,
  copyGame,
  copyState,
  type GameState,
  setupOf
} from './state'

/** iPride C: 20 after 3, 15 after 4, 10 after 5; 7 innings, regulation after 5. */
function rulesFor(
  change: Partial<GameRules> = {},
  presetId: PresetId = 'ipride.C'
): GameRulesForGame {
  const chain = { presetId, rules: { ...PRESETS[presetId].rules, ...change } }
  return rulesForGame({ homeRules: chain, awayRules: chain })
}

/** The start of a half, with nothing played in it. */
function at(
  inning: number,
  half: 'top' | 'bottom',
  [away, home]: [number, number],
  rules = rulesFor()
): GameState {
  const state = copyState(game())
  state.gameData.rules = rules
  const line = state.liveData.linescore
  line.currentInning = inning
  line.isTopInning = half === 'top'
  line.teams.away.runs = away
  line.teams.home.runs = home
  const play = state.liveData.plays.currentPlay!
  play.about.inning = inning
  play.about.halfInning = half
  return state
}

describe('the run-ahead rule', function () {
  it('ends the game for either side at the end of a full inning', function () {
    const step = { afterInning: 5, lead: 10 }
    expect(runAheadReached(at(6, 'top', [10, 0]))).deep.equals(step)
    expect(runAheadReached(at(6, 'top', [0, 10]))).deep.equals(step)
    expect(runAheadReached(at(6, 'top', [9, 0]))).equals(null)
  })

  it('takes the step of the innings played', function () {
    expect(runAheadReached(at(4, 'top', [19, 0]))).equals(null)
    expect(runAheadReached(at(4, 'top', [20, 0]))?.afterInning).equals(3)
    expect(runAheadReached(at(5, 'top', [15, 0]))?.afterInning).equals(4)
    expect(runAheadReached(at(3, 'top', [30, 0]))).equals(null)
    expect(runAheadReached(at(8, 'top', [30, 0]))?.afterInning).equals(5)
  })

  it('ends it for a home side ahead once the visitors have batted, and not for the visitors', function () {
    expect(runAheadReached(at(5, 'bottom', [0, 10]))?.lead).equals(10)
    expect(runAheadReached(at(5, 'bottom', [10, 0]))).equals(null)
  })

  it('ends it the moment the home side reaches the margin while batting', function () {
    const batting = after(at(5, 'bottom', [0, 9]), strike)
    expect(runAheadReached(batting)).equals(null)
    batting.liveData.linescore.teams.home.runs = 10
    expect(runAheadReached(batting)).deep.equals({ afterInning: 5, lead: 10 })
  })

  it('waits for the end of the half while the visitors bat', function () {
    expect(runAheadReached(after(at(6, 'top', [12, 0]), ball))).equals(null)
  })

  it('waits for the full inning where the home side always bats', function () {
    const rules = rulesFor({ runAheadHomeAlwaysBats: true })
    expect(runAheadReached(at(5, 'bottom', [0, 10], rules))).equals(null)
    expect(runAheadReached(at(6, 'top', [0, 10], rules))?.lead).equals(10)
  })

  it('stays dismissed for the half, and is met again at the next', function () {
    const state = at(6, 'top', [10, 0])
    state.meta.runAheadDismissed = { inning: 6, top: true }
    expect(runAheadReached(state)).equals(null)
    const next = at(7, 'top', [10, 0])
    next.meta.runAheadDismissed = { inning: 6, top: true }
    expect(runAheadReached(next)?.lead).equals(10)
  })

  it('is never met in a final game, a tie, or baseball', function () {
    const over = at(6, 'top', [10, 0])
    over.final = true
    expect(runAheadReached(over)).equals(null)
    expect(runAheadReached(at(6, 'top', [4, 4]))).equals(null)
    expect(runAheadReached(at(6, 'top', [30, 0], BASEBALL_GAME_RULES))).equals(
      null
    )
  })
})

describe('a half with nothing played in it', function () {
  it('has begun at its first pitch', function () {
    const state = at(6, 'top', [0, 0])
    expect(halfUnbegun(state)).equals(true)
    expect(halfUnbegun(after(state, ball))).equals(false)
  })

  it('has begun once a play of it is filed', function () {
    const state = at(6, 'top', [0, 0])
    const filed = copyState(state.liveData.plays.currentPlay!)
    state.liveData.plays.allPlays.push(filed)
    expect(halfUnbegun(state)).equals(false)
    filed.about.halfInning = 'bottom'
    expect(halfUnbegun(state)).equals(true)
  })
})

describe('regulation', function () {
  it('is five full innings, or the visitors having batted in the fifth with the home side ahead', function () {
    expect(regulationState(at(5, 'top', [0, 1]))).equals('notYet')
    expect(regulationState(at(5, 'bottom', [0, 1]))).equals('regulation')
    expect(regulationState(at(5, 'bottom', [1, 0]))).equals('notYet')
    expect(regulationState(at(5, 'bottom', [1, 1]))).equals('notYet')
    expect(regulationState(at(6, 'top', [1, 1]))).equals('regulation')
  })

  it('counts the inning whose third out is made on the play still open', function () {
    const state = at(5, 'bottom', [1, 0])
    state.liveData.linescore.outs = 3
    expect(regulationState(state)).equals('regulation')
  })

  it('is not said where the rules set no such length', function () {
    expect(regulationState(at(9, 'top', [1, 0], BASEBALL_GAME_RULES))).equals(
      null
    )
  })
})

describe('a tie', function () {
  it('is asked about only when tied under rules that play on', function () {
    const playOn = rulesFor({ tiesAllowed: false })
    expect(asksAboutTie(at(8, 'top', [2, 2], playOn))).equals(true)
    expect(asksAboutTie(at(8, 'top', [3, 2], playOn))).equals(false)
    expect(asksAboutTie(at(8, 'top', [2, 2]))).equals(false)
  })
})

describe('the extra-inning runner', function () {
  const rules = rulesFor({ extraInningRunner: { fromInning: 8 } })

  it('is the batter before the leadoff man, in either half', function () {
    const top = at(8, 'top', [0, 0], rules)
    top.liveData.boxscore.teams.away.battingIndex = 3
    expect(extraInningRunnerOf(top)).equals(3)
    const bottom = at(8, 'bottom', [0, 0], rules)
    expect(extraInningRunnerOf(bottom)).equals(18)
  })

  it('waits for its inning, and for a rule', function () {
    expect(extraInningRunnerOf(at(7, 'top', [0, 0], rules))).equals(null)
    expect(extraInningRunnerOf(at(12, 'top', [0, 0]))).equals(null)
  })

  it('is nobody when only the leadoff man is in the order', function () {
    const alone = at(8, 'top', [0, 0], rules)
    alone.liveData.boxscore.teams.away.battingOrder = [1]
    expect(extraInningRunnerOf(alone)).equals(null)
  })
})

const RUNNER = { extraInningRunner: { fromInning: 8 } }
const dismiss: ScoringAction = { type: 'gameFlow', kind: 'dismissRunAhead' }
const place = (runner: number, base: '1B' | '2B'): ScoringAction => ({
  type: 'gameFlow',
  kind: 'placeRunner',
  runner,
  base
})
const scores = (runner: number): ScoringAction => ({
  type: 'runnerMovement',
  runner,
  to: 'home'
})
/** The bottom of the seventh, over at once: the next half is the top of the eighth. */
const extras = (change: Partial<GameRules> = {}): GameState =>
  after(at(7, 'bottom', [2, 2], rulesFor({ ...RUNNER, ...change })), endHalf)
const placedRows = (
  state: GameState
): GameState['liveData']['plays']['allPlays'][0]['runners'] =>
  state.liveData.plays.currentPlay!.runners

describe('the run-ahead decision', function () {
  it('is asked where the game would wait for a batter, and dismissed for the half', function () {
    const state = at(5, 'bottom', [0, 10])
    expect(nextDecision(state)).equals('runAhead')
    const played = after(state, dismiss)
    expect(played.meta.runAheadDismissed).deep.equals({ inning: 5, top: false })
    expect(nextDecision(played)).equals('ready')
    expect(asGameState(copyState(played)).meta.runAheadDismissed).deep.equals({
      inning: 5,
      top: false
    })
    expect(nextDecision(after(played, endHalf))).equals('runAhead')
  })

  it('refuses no scoring', function () {
    expect(play(at(5, 'bottom', [0, 10]), strike).problems).deep.equals([])
  })

  it('waits while a play is open', function () {
    const state = after(
      at(5, 'bottom', [0, 10]),
      { type: 'ballInPlay', contact: 'swing', fielder: F.CF },
      { type: 'result', eventType: 'single' }
    )
    expect(state.pending).not.equals(null)
    expect(nextDecision(state)).not.equals('runAhead')
  })
})

describe('the runner the rules place', function () {
  it('stands on second in each half, the batter before the leadoff man', function () {
    const top = extras()
    expect(bases(top)).deep.equals([null, 9, null])
    expect(placedRows(top)).to.have.length(1)
    const bottom = after(top, endHalf)
    expect(bottom.liveData.linescore.isTopInning).equals(false)
    expect(bases(bottom)).deep.equals([null, 18, null])
  })

  it('is placed neither before his inning nor without the rule', function () {
    const early = after(at(6, 'bottom', [2, 2], rulesFor(RUNNER)), endHalf)
    expect(bases(early)).deep.equals([null, null, null])
    const none = after(at(9, 'top', [2, 2]), endHalf)
    expect(bases(none)).deep.equals([null, null, null])
    expect(none).not.have.property('automaticRunner')
  })

  it('gives the fielding team his run, and no pitcher', function () {
    const eighth = after(at(7, 'bottom', [0, 0], rulesFor(RUNNER)), endHalf)
    const state = after(eighth, scores(9))
    const run = placedRows(state).find(row => row.movement.runScored === true)!
    expect(run.details).include({
      responsiblePitcher: null,
      chargedToTeam: true,
      earned: false
    })
    const ended = after(state, endHalf)
    expect(replayBoxScore(ended).home.pitching.at(-1)).include({
      name: 'Team',
      r: 1,
      er: 0
    })
    const lines = gameStatLines(
      ended.liveData.plays.allPlays.map(play =>
        foldPlay(ended, play, { setupBefore: setupOf(ended), actions: [] })
      ),
      { homeTeamId: 'home', awayTeamId: 'away' },
      new Set(Array.from({ length: 18 }, (_, i) => i + 1))
    )
    if (lines.kind !== 'lines') throw new Error(lines.detail)
    expect(lines.teamLines).to.have.length(1)
    expect(lines.teamLines![0]).include({
      teamId: 'home',
      pitch_r: 1,
      pitch_er: 0
    })
    expect(lines.lines.every(line => line.pitch_r === 0)).equals(true)
  })

  it('charges the pitcher who began the half where the rules charge no team', function () {
    const state = extras({ tiebreakerRunChargedToTeam: false })
    const [row] = placedRows(state)
    expect(row.details.responsiblePitcher?.id).equals(10)
    expect(row.details).not.have.property('chargedToTeam')
  })

  it('is charged to a pitcher who comes in before the first pitch of the half', function () {
    const state = after(extras({ tiebreakerRunChargedToTeam: false }), {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'P',
      player: 12
    })
    expect(placedRows(state)[0].details.responsiblePitcher?.id).equals(12)
    const line = state.liveData.linescore
    expect(line.offense.responsiblePitcher?.second?.id).equals(12)
    expect(line.errorlessOuts?.pitchers.map(e => e.pitcher.id)).deep.equals([
      12
    ])
    const later = after(state, ball, {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'P',
      player: 10
    })
    expect(
      later.liveData.linescore.offense.responsiblePitcher?.second?.id
    ).equals(12)
  })

  it('gives way to the man the scorer places before the first pitch', function () {
    const same = after(extras(), place(9, '2B'))
    expect(placedRows(same)).to.have.length(1)
    const other = after(extras(), place(8, '2B'))
    expect(bases(other)).deep.equals([null, 8, null])
    expect(placedRows(other).map(row => row.details.runner.id)).deep.equals([8])
    const moved = after(extras(), place(9, '1B'))
    expect(bases(moved)).deep.equals([9, null, null])
    const beside = after(extras(), place(8, '1B'))
    expect(bases(beside)).deep.equals([8, 9, null])
    // Once the half is under way he stays.
    expect(
      applyAction(after(extras(), ball), place(8, '2B')).problems
    ).to.have.length(1)
  })

  it('waits for a pitcher, and for the first play of a game read from documents', function () {
    const state = at(7, 'bottom', [2, 2], rulesFor(RUNNER))
    state.liveData.boxscore.teams.home.defense.P = null
    const waiting = after(state, endHalf)
    expect(waiting.automaticRunner).deep.equals({ runner: null })
    expect(bases(waiting)).deep.equals([null, null, null])
    const ready = after(waiting, {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'P',
      player: 10
    })
    expect(bases(ready)).deep.equals([null, 9, null])
    // At the first pitch, when nothing opened the half before it.
    const opened = at(8, 'top', [2, 2], rulesFor(RUNNER))
    opened.automaticRunner = { runner: null }
    expect(bases(after(opened, ball))).deep.equals([null, 9, null])
  })

  it('leaves a half the scorer set by hand, and one with a runner on, as they are', function () {
    const set = after(extras(), {
      type: 'gameFlow',
      kind: 'override',
      inning: 9,
      top: true,
      bases: [4, null, null]
    })
    expect(bases(after(set, ball))).deep.equals([4, null, null])
    const held = at(8, 'top', [2, 2], rulesFor(RUNNER))
    held.automaticRunner = { runner: null }
    held.liveData.linescore.offense.first = { id: 5, fullName: 'Player 5' }
    expect(bases(after(held, ball))).deep.equals([5, null, null])
  })

  it('survives a save: his documents are valid, and the log makes the same game', function () {
    const rules = rulesFor({ extraInningRunner: { fromInning: 1 } })
    const context = { rules, teams: game().gameData.teams }
    const setup = setupOf(game())
    const start = replayPlays(
      { plays: [], currentPlay: null },
      { gamePk: 'gam_runner', setup, ...context }
    ).state
    const log: ScoringAction[] = [
      strike,
      scores(9),
      { type: 'ballInPlay', contact: 'swing', fielder: F.CF },
      { type: 'result', eventType: 'single' },
      close,
      { ...endHalf },
      ball,
      scores(18),
      dismiss
    ]
    let state = start
    let current: Segment = { setupBefore: setup, actions: [] }
    const finished: Array<ReturnType<typeof segmentAfter>['finished'][0]> = []
    for (const action of log) {
      const applied = applyAction(copyGame(state), action)
      expect(applied.problems).deep.equals([])
      const split = segmentAfter(state, action, applied, current)
      finished.push(...split.finished)
      current = split.current
      state = applied.state
    }
    const plays = finished.map(({ play, segment }) =>
      foldPlay(state, play, segment)
    )
    for (const doc of plays) expect(gumboViolations(doc)).deep.equals([])
    const scored = plays
      .flatMap(doc => doc.runners ?? [])
      .filter(row => row.details?.isScoringEvent === true)
    expect(scored[0].details).include({
      responsiblePitcher: null,
      chargedToTeam: true
    })
    const again = replayPlays(
      {
        plays,
        currentPlay: foldCurrentPlay(
          state,
          state.liveData.plays.currentPlay,
          current
        )
      },
      { gamePk: 'gam_runner', setup, ...context }
    )
    expect(again.problems).deep.equals([])
    expect(again.state.liveData).deep.equals(state.liveData)
    expect(again.state.meta.runAheadDismissed).deep.equals(
      state.meta.runAheadDismissed
    )
  })
})
