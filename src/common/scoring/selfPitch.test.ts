import { expect } from 'chai'
import { describe, it } from 'mocha'

import { importedStatistics } from '../../server/scoring/historicalStatistics'
import {
  projectScoringGame,
  scoringIdsIn
} from '../../server/scoring/projection'
import { expandedGameStatLines } from '../../server/stats/expandedStats'
import { gameStatLines } from '../../server/stats/gumboStats'
import { MemoryStore } from '../../test/replayGameFixture'
import { after, F, game, TEAMS } from '../../test/scoringGames'
import { softballGame } from '../../test/softballRules'
import { emptyAdvancedStats } from '../advancedStats'
import { gumboViolations } from '../gumbo/validate'
import type { GumboPlay } from '../gumboPlay'
import { replayBoxScore } from '../replay/replayBoxScore'
import { promptContext, type ScoringAction } from './actions'
import { applyAction } from './apply'
import { rulesOf } from './gameRules'
import { foldPlay, recordOf } from './gumbo'
import { selfPitchRefusal } from './lineup'
import { nextDecision } from './rules'
import { ScoringSession } from './session'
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
const IPRIDE_C = softballGame({ homeRunLimit: 1 })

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

  it('gives nobody on its side an LBFP or a pitching count, and its batters theirs', function () {
    const result = expandedGameStatLines(
      stored(selfPitched().state),
      { homeTeamId: TEAMS.home.id, awayTeamId: TEAMS.away.id },
      new Set(Array.from({ length: 18 }, (_, i) => i + 1)),
      undefined,
      { fenceDistanceFt: 300, hardHitMph: 50, startStrikes: 0 }
    )
    if (result.kind !== 'lines') throw new Error(result.detail)
    for (const { extra, advanced } of result.lines) {
      expect(extra).includes({ appeared: false, pitches: 0, lbfp: null })
      expect(advanced?.pitching).deep.equals(emptyAdvancedStats().pitching)
    }
    const walk = result.lines.find(line => line.gumboId === 1)
    expect(walk?.advanced?.batting).deep.include({ pitchedPa: 1, ps: 4 })
  })

  it("puts its run on the replay box score's Team line, which the pitching totals count", function () {
    const box = replayBoxScore(selfPitched().state)
    const team = box.home.pitching.at(-1)!
    expect(team).includes({
      id: SELF_PITCH_ID,
      name: SELF_PITCH.fullName,
      r: 1,
      outs: 0,
      pc: null,
      lbfp: null
    })
    // Nobody else on the home side is charged the run.
    expect(box.home.pitching.slice(0, -1).map(line => line.r)).deep.equals(
      box.home.pitching.slice(0, -1).map(() => 0)
    )
    expect(box.away.pitching.map(line => line.id)).not.includes(SELF_PITCH_ID)
  })

  it('puts its run on the Team line of a box score counted from its stored plays', function () {
    const { box } = importedStatistics(
      {
        id: 'game-self-pitch',
        awayTeamId: TEAMS.away.id,
        homeTeamId: TEAMS.home.id,
        awayTeamName: TEAMS.away.name,
        homeTeamName: TEAMS.home.name,
        rules: IPRIDE_C
      },
      stored(selfPitched().state)
    )
    expect(box!.home.pitching.at(-1)).includes({ id: SELF_PITCH_ID, r: 1 })
    expect(
      box!.home.pitching.filter(line => line.id === SELF_PITCH_ID)
    ).to.have.length(1)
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

  it("credits a ball at P to the position, and to no player's fielding line", function () {
    const started = after(ipride(), selfPitch)
    const batted: ScoringAction = {
      type: 'ballInPlay',
      contact: 'swing',
      fielder: 'P'
    }
    const caught = after(
      started,
      batted,
      { type: 'result', eventType: 'field_out', outBy: 'catch' },
      close
    )
    expect(caught.liveData.linescore.outs).equals(1)
    const [out] = caught.liveData.plays.allPlays.at(-1)!.runners
    expect(out.credits).deep.equals([{ credit: 'f_putout', position: 'P' }])
    const missed = after(
      started,
      batted,
      { type: 'result', eventType: 'field_error' },
      { type: 'fieldingPlay', fielders: ['P'], error: 'P' },
      close
    )
    expect(missed.liveData.linescore.teams.home.errors).equals(1)
    expect(
      missed.liveData.plays.allPlays
        .at(-1)!
        .runners.flatMap(runner => runner.credits)
        .some(credit => credit.player != null)
    ).equals(false)
    // A player who pitches fields his own.
    expect(applyAction(ipride(), batted).problems[0]?.code).equals(
      'unknownPlayer'
    )
  })

  it('tells a model that nobody plays P, and only then', function () {
    const nobody = /^Nobody plays P\. .*never asked\.$/m
    expect(promptContext(after(ipride(), selfPitch))).match(nobody)
    expect(promptContext(ipride())).not.match(nobody)
    expect(promptContext(game())).not.match(nobody)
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

  it('is refused on a Baseball game however a roster save puts it at P, and taken on an iPride game', function () {
    const roster = (state: GameState): ScoringAction => {
      const setup = setupOf(state)
      setup.sides.home.defense.P = SELF_PITCH_ID
      return { type: 'lineup', kind: 'roster', side: 'home', setup }
    }
    const baseball = game()
    const refused = applyAction(baseball, roster(baseball)).problems
    expect(refused).to.have.length(1)
    expect(refused).deep.equals(applyAction(baseball, selfPitch).problems)
    expect(JSON.stringify(refused)).includes('invalid or duplicate defender')
    const iPride = ipride()
    const taken = applyAction(iPride, roster(iPride))
    expect(taken.problems).deep.equals([])
    expect(taken.state.liveData.linescore.defense.P).deep.equals(SELF_PITCH)
  })

  it('refuses a stored setup holding it at P only under rules that fold like Baseball', function () {
    const sides = setupOf(game()).sides
    sides.away.defense.P = SELF_PITCH_ID
    const teams = game().gameData.teams
    expect(selfPitchRefusal(sides, teams, rulesOf(game()))).equals(
      `${teams.away.name} has an invalid or duplicate defender.`
    )
    expect(selfPitchRefusal(sides, teams, IPRIDE_C)).equals(undefined)
    expect(
      selfPitchRefusal(setupOf(game()).sides, teams, rulesOf(game()))
    ).equals(undefined)
  })

  it('is kept through the account projection a saved game is read with, and no account is looked up for it', async function () {
    const store = new MemoryStore()
    const session = ScoringSession.start(store, 'g1', ipride())
    const apply = (action: ScoringAction): void => {
      expect(
        session.apply(action).problems,
        JSON.stringify(action)
      ).deep.equals([])
    }
    // The stand-in to the mound, a walk, and a pitch to the next batter.
    apply(selfPitch)
    while (nextDecision(session.state) !== 'close') apply(ball)
    apply(close)
    apply(ball)
    await session.flush()
    const stored = store.storedForms()
    const ids = scoringIdsIn(stored)
    expect(ids).not.include(SELF_PITCH_ID)
    expect(ids).include(F.CF)
    const looked: number[] = []
    const projected = projectScoringGame(stored, id => {
      looked.push(id)
      return id
    })
    expect(looked).not.include(SELF_PITCH_ID)
    const records = [...projected.plays, projected.currentPlay].flatMap(
      play => {
        const record = recordOf(play, TEAMS)
        return record == null ? [] : [record]
      }
    )
    expect(
      records
        .flatMap(record => record.actions)
        .filter(
          action =>
            action.type === 'lineup' &&
            action.kind === 'position' &&
            action.player === SELF_PITCH_ID
        )
    ).to.have.length(1)
    expect(records.at(-1)!.setupBefore.sides.home.defense.P).equals(
      SELF_PITCH_ID
    )
  })
})
