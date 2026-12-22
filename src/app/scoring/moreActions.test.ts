import { expect } from 'chai'
import { describe, it } from 'mocha'

import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import type { GameRules } from '../../common/gameRules/types'
import { RULED_OUT } from '../../common/scoring/rules'
import { EMPTY_SPOT } from '../../common/scoring/state'
import { completeMotions } from '../../test/scoringHelpers'
import { scoringSession } from '../../test/scoringSession'
import { gameFixture } from './isUnscoredGame.test'
import {
  MORE_GROUPS,
  moreEligibility,
  type MoreInput,
  moreInputOf,
  moreShown
} from './moreActions'
import { OWN_BALL } from './ruleLabels'
import { asScoringPlay } from './scoringContract'
import { runnerReasons } from './scoringFlow'
import { initialScoringState, scoringReducer } from './scoringMachine'
import { baseIds, playerRef } from './scoringSelectors'
import type { ScoringState } from './scoringTypes'
function initial(mask = 0): ScoringState {
  const state = initialScoringState(scoringSession(gameFixture))
  for (const [i, key] of (['first', 'second', 'third'] as const).entries())
    if ((mask & (1 << i)) !== 0)
      state.session.liveData.linescore.offense[key] = playerRef(
        state.session,
        i + 2
      )
  return state
}
function more(state: ScoringState, input: MoreInput): ScoringState {
  return scoringReducer(state, { type: 'MORE', input })
}
function resolveHomes(state: ScoringState): ScoringState {
  state = completeMotions(state)
  while (state.session.homeQueue.length > 0)
    state = completeMotions(
      scoringReducer(state, { type: 'HOME', decision: 'safe' })
    )
  return state
}
describe('More local scoring actions', function () {
  it('offers no Double Play: a double play is a ball in play, in Swing and Bunt', function () {
    expect(MORE_GROUPS.map(group => group.label)).not.include('Ball in play')
    expect(
      MORE_GROUPS.flatMap(group => [...group.actions] as string[])
    ).not.include('Double Play')
    const state = initial(1)
    expect(
      more(state, { action: 'Double Play' } as unknown as MoreInput)
    ).equals(state)
  })
  it('takes a play as the first of a game an empty spot leads off', function () {
    const state = initial()
    const { rules } = state.session.gameData
    state.session.gameData.rules = {
      ...rules,
      rules: { ...rules.rules, shortLineup: 'automaticOut' }
    }
    const away = state.session.liveData.boxscore.teams.away
    away.battingOrder = [EMPTY_SPOT, ...away.battingOrder.slice(1)]
    state.session.liveData.plays.currentPlay = null
    expect(moreEligibility(state, 'Hit by Pitch')).equals(undefined)
    // Placing a runner is no play: it would be refused.
    expect(moreEligibility(state, 'Place a Runner (Tiebreaker)')).equals(
      'Choose the next batter first'
    )
    const hit = more(state, { action: 'Hit by Pitch' })
    const { allPlays } = hit.session.liveData.plays
    expect(allPlays[0].result.eventType).equals('ts_automatic_out')
    expect(hit.session.liveData.linescore.outs).equals(1)
    expect(hit.session.pending).not.equals(null)
    expect(hit.session.liveData.plays.currentPlay?.matchup.batter.id).equals(
      away.battingOrder[1]
    )
  })
  for (const action of [
    'Hit by Pitch',
    'Intentional Walk',
    "Catcher's Interference"
  ] as const)
    it(`${action} awards only forced runners for every occupancy and counts only a delivered HBP`, function () {
      for (let mask = 0; mask < 8; mask++) {
        const start = initial(mask)
        const state = resolveHomes(more(start, { action }))
        expect(state.phase).oneOf(['ready', 'awaitingBatter'])
        expect(state.session.liveData.linescore.offense.first?.id).equals(1)
        expect(state.session.liveData.linescore.teams.away.runs).equals(
          mask === 7 ? 1 : 0
        )
        expect(
          state.session.liveData.boxscore.teams.home.pitchCounts[10] ?? 0
        ).equals(action === 'Hit by Pitch' ? 1 : 0)
        const play = state.session.liveData.plays.allPlays.at(-1)!
        expect(play.result.event).equals(action)
        expect(play.hitData).equals(undefined)
        expect(
          play.runners.every(
            r =>
              r.details.movementReason === action ||
              r.details.movementReason === 'Safe at home'
          )
        ).equals(true)
        expect(play.playEvents.filter(e => e.isPitch)).has.length(
          action === 'Hit by Pitch' ? 1 : 0
        )
        expect(state.session.liveData.linescore.teams.away.hits).equals(0)
        asScoringPlay(play)
      }
    })
  it('awards balk bases without completing or advancing the batter appearance', function () {
    for (let mask = 1; mask < 8; mask++) {
      const start = initial(mask)
      const state = resolveHomes(more(start, { action: 'Balk' }))
      expect(state.phase).equals('ready')
      expect(state.pendingPlay).equals(null)
      expect(state.session.liveData.linescore.offense.batter?.id).equals(1)
      expect(state.session.liveData.plays.allPlays).has.length(0)
      expect(state.session.liveData.linescore.teams.away.runs).equals(
        (mask & 4) !== 0 ? 1 : 0
      )
      let undone = state
      while (undone.past.length > 0)
        undone = scoringReducer(undone, { type: 'UNDO' })
      expect(undone.session.liveData.linescore.offense).deep.equals(
        start.session.liveData.linescore.offense
      )
    }
  })
  it('places batters immediately only with empty bases and preserves counts and Undo', function () {
    for (let mask = 0; mask < 8; mask++)
      for (const base of [1, 2, 3]) {
        const start = initial(mask)
        const result = more(start, { action: 'Put Batter on Base', base })
        if (mask !== 0) {
          expect(result).equals(start)
          continue
        }
        const state = completeMotions(result)
        expect(state.phase).equals('ready')
        expect(state.pendingPlay).equals(null)
        expect(state.correctionWindow).equals(null)
        expect(state.session.homeQueue).deep.equals([])
        expect(baseIds(state.session)[base - 1]).equals(1)
        expect(state.session.liveData.linescore.offense.batter?.id).equals(2)
        expect(state.session.liveData.linescore.teams.away.hits).equals(0)
        expect(
          state.session.liveData.plays.allPlays
            .at(-1)!
            .playEvents.some(e => e.isPitch)
        ).equals(false)
        expect(scoringReducer(state, { type: 'UNDO' }).session).deep.equals(
          start.session
        )
      }
    for (const base of [undefined, 0, 4]) {
      const start = initial()
      expect(more(start, { action: 'Put Batter on Base', base })).equals(start)
    }
  })
  for (const reason of ['Wild Pitch', 'Passed Ball'])
    it(`${reason} asks whether to add a ball or use the existing pitch without an RBI`, () => {
      for (const from of [1, 2, 3])
        for (const pitch of [false, true]) {
          let start = initial(1 << (from - 1))
          const id = from + 1
          if (pitch)
            start = scoringReducer(start, { type: 'PITCH', kind: 'ball' })
          const count =
            start.session.liveData.boxscore.teams.home.pitchCounts[10] ?? 0
          const draft = scoringReducer(start, {
            type: 'RUNNER_DROP',
            id,
            to: from + 1,
            decision: 'safe',
            generation: start.generation
          })
          expect(runnerReasons(draft)).includes(reason)
          expect(
            scoringReducer(draft, { type: 'RUNNER_CANCEL' }).session
          ).deep.equals(start.session)
          const final = completeMotions(
            scoringReducer(
              scoringReducer(draft, { type: 'RUNNER_REASON', reason }),
              reason === 'Passed Ball' && !pitch
                ? { type: 'RUNNER_PITCH_KIND', kind: 'ball' }
                : { type: 'RUNNER_PITCH', addBall: !pitch }
            )
          )
          expect(final.phase).equals('ready')
          expect(final.session.liveData.linescore.offense.batter?.id).equals(1)
          expect(final.session.liveData.linescore.balls).equals(1)
          expect(
            final.session.liveData.boxscore.teams.home.pitchCounts[10] ?? 0
          ).equals(count + (pitch ? 0 : 1))
          expect(final.session.liveData.linescore.teams.away.runs).equals(
            from === 3 ? 1 : 0
          )
          const play = final.session.liveData.plays.currentPlay!
          expect(play.result.rbi).equals(0)
          expect(play.playEvents.at(-1)!.details.code).equals(
            reason === 'Wild Pitch' ? 'wild_pitch' : 'passed_ball'
          )
          expect(play.playEvents.at(-1)!.isPitch).equals(false)
          expect(
            play.source.teamstation.runnerActions!.at(-1)!.pitchReference
          ).deep.equals(final.session.recentPitch)
          expect(scoringReducer(final, { type: 'UNDO' }).session).deep.equals(
            start.session
          )
        }
    })
  it('places only a roster player on an empty base without a pitch or batter completion', function () {
    const start = initial(1)
    for (const input of [
      { action: 'Place a Runner (Tiebreaker)', base: 1, playerId: 3 },
      { action: 'Place a Runner (Tiebreaker)', base: 2, playerId: 1 },
      { action: 'Place a Runner (Tiebreaker)', base: 2, playerId: 2 },
      { action: 'Place a Runner (Tiebreaker)', base: 2, playerId: 999 },
      { action: 'Place a Runner (Tiebreaker)', base: 4, playerId: 3 }
    ] as MoreInput[])
      expect(more(start, input)).equals(start)
    const state = more(start, {
      action: 'Place a Runner (Tiebreaker)',
      base: 2,
      playerId: 3
    })
    expect(baseIds(state.session)).deep.equals([2, 3, null])
    expect(state.phase).equals('ready')
    expect(
      state.session.liveData.plays.currentPlay!.playEvents[0].isPitch
    ).equals(false)
    expect(scoringReducer(state, { type: 'UNDO' }).session).deep.equals(
      start.session
    )
  })
  for (const action of ['Wild Pitch', 'Passed Ball'] as const)
    it(`${action} handles an appearance boundary and cancels completely`, function () {
      let state = initial()
      for (let n = 0; n < 4; n++)
        state = scoringReducer(state, { type: 'PITCH', kind: 'ball' })
      state = scoringReducer(completeMotions(state), { type: 'CLOSE_PLAY' })
      const before = state
      state = more(state, { action })
      expect(state.moreDraft?.action).equals(action)
      expect(
        JSON.stringify(scoringReducer(state, { type: 'RUNNER_CANCEL' }).session)
      ).equals(JSON.stringify(before.session))
      state = scoringReducer(state, {
        type: 'RUNNER_DROP',
        id: 1,
        to: 2,
        decision: 'safe',
        generation: state.generation
      })
      state = scoringReducer(
        state,
        action === 'Passed Ball'
          ? { type: 'RUNNER_PITCH_KIND', kind: 'ball' }
          : { type: 'RUNNER_PITCH', addBall: false }
      )
      state = completeMotions(state)
      expect(state.phase).equals('ready')
      expect(state.moreDraft).equals(undefined)
      expect(state.session.liveData.boxscore.teams.home.pitchCounts[10]).equals(
        action === 'Passed Ball' ? 5 : 4
      )
      const record =
        state.session.liveData.plays.currentPlay!.source.teamstation.runnerActions!.at(
          -1
        )!
      expect(record.reason).equals(action)
      expect(record.pitchReference).deep.equals(
        action === 'Passed Ball'
          ? { atBatIndex: 1, index: 0 }
          : { atBatIndex: 0, index: 3 }
      )
      const dead = scoringReducer(state, { type: 'PITCH', kind: 'foul' })
      expect(moreEligibility(dead, action)).equals(
        'Record an eligible pitch first'
      )
      expect(more(dead, { action })).equals(dead)
    })
  it('enforces dropped-third eligibility and preserves the strikeout when the batter reaches', function () {
    for (const occupied of [false, true])
      for (const outs of [0, 2]) {
        let state = initial(occupied ? 1 : 0)
        state.session.liveData.linescore.outs = outs
        expect(moreEligibility(state, 'Dropped Third Strike')).not.equals(
          undefined
        )
        state = scoringReducer(state, { type: 'PITCH', kind: 'called' })
        state = scoringReducer(state, { type: 'PITCH', kind: 'swing' })
        if (occupied && outs === 0) {
          expect(more(state, { action: 'Dropped Third Strike' })).equals(state)
          continue
        }
        state = more(state, { action: 'Dropped Third Strike' })
        expect(state.phase).equals('runnerMovement')
        expect(state.session.liveData.linescore.outs).equals(outs)
        expect(
          state.session.liveData.boxscore.teams.home.pitchCounts[10]
        ).equals(3)
        state = completeMotions(state)
        expect(state.phase).equals('runnerDecision')
        if (!occupied) {
          state = resolveHomes(
            scoringReducer(state, {
              type: 'RUNNER_DECIDE',
              decision: 'safe'
            })
          )
          expect(baseIds(state.session)[0]).equals(1)
          expect(
            state.session.liveData.plays.currentPlay!.result.eventType
          ).equals('strikeout')
        }
      }
  })
  it('records an unseen batter out only after credits and respects ready/runner eligibility', function () {
    let state = more(initial(), { action: 'Batter Out — Other' })
    expect(state.phase).equals('chooseThrower')
    expect(state.session.liveData.linescore.outs).equals(0)
    expect(moreEligibility(state, 'Intentional Walk')).equals(
      'Finish the current play first'
    )
    state = scoringReducer(state, {
      type: 'THROWER',
      id: 10,
      point: { x: 0, z: -18 },
      generation: state.generation
    })
    state = completeMotions(
      scoringReducer(state, { type: 'DEFENDER', generation: state.generation })
    )
    expect(state.session.liveData.linescore.outs).equals(1)
    expect(state.session.liveData.plays.currentPlay!.hitData).equals(undefined)
    expect(moreEligibility(initial(), 'Balk')).equals('No runners on base')
    const stale = initial(1)
    stale.session.recentPitch = { atBatIndex: 999, index: 0 }
    expect(more(stale, { action: 'Wild Pitch' })).equals(stale)
    const missing = initial()
    missing.session.liveData.plays.currentPlay = null
    expect(moreEligibility(missing, 'Balk')).equals(
      'Choose the next batter first'
    )
  })
})

describe('More under a game’s rules', function () {
  const iPride = (mask = 0, change: Partial<GameRules> = {}): ScoringState => {
    const state = initial(mask)
    state.session.gameData.rules = rulesForGame({
      homeRules: {
        presetId: 'ipride.C',
        rules: { ...PRESETS['ipride.C'].rules, fielders: 9, ...change }
      },
      awayRules: {
        presetId: 'ipride.C',
        rules: { ...PRESETS['ipride.C'].rules, fielders: 9, ...change }
      }
    })
    return state
  }

  it('rules out the own-ball row unless a two-strike own ball is a strike, before asking the engine', function () {
    expect(moreEligibility(initial(), OWN_BALL)).equals(RULED_OUT)
    expect(moreShown(initial(), OWN_BALL)).equals(false)
    expect(moreEligibility(iPride(), OWN_BALL)).equals(undefined)
    const unsettled = { ...iPride(), phase: 'trajectory' as const }
    expect(moreEligibility(unsettled, OWN_BALL)).not.equals(undefined)
    const empty = iPride()
    empty.session.liveData.plays.currentPlay = null
    expect(moreEligibility(empty, OWN_BALL)).equals(
      'Choose the next batter first'
    )
    expect(MORE_GROUPS.flatMap(group => [...group.actions])).includes(OWN_BALL)
  })

  it('sends Illegal Pitch to the engine: ruled out under the balk, Balk ruled out under the illegal pitch', function () {
    expect(moreEligibility(initial(1), 'Illegal Pitch')).equals(RULED_OUT)
    expect(moreEligibility(initial(1), 'Balk')).equals(undefined)
    expect(moreEligibility(iPride(1), 'Balk')).equals(RULED_OUT)
    expect(moreEligibility(iPride(1), 'Illegal Pitch')).equals(undefined)
    expect(moreShown(iPride(1), 'Balk')).equals(false)
    // A reason other than the rules greys the row rather than hiding it.
    expect(moreEligibility(iPride(0), 'Wild Pitch')).equals(RULED_OUT)
    expect(moreShown(initial(0), 'Wild Pitch')).equals(true)
  })

  it('posts an illegal pitch as a battery event and resolves the runners as a balk does', function () {
    const start = iPride(1)
    const state = resolveHomes(more(start, { action: 'Illegal Pitch' }))
    expect(
      state.log.some(
        action =>
          action.type === 'batteryEvent' && action.kind === 'illegal_pitch'
      )
    ).equals(true)
    expect(state.phase).equals('ready')
    expect(state.session.liveData.linescore.balls).equals(
      start.session.liveData.linescore.balls + 1
    )
    // Where it advances the runners, they move as a balk's do.
    const advanced = resolveHomes(
      more(iPride(1, { illegalPitchPenalty: 'ballAndAdvance' }), {
        action: 'Illegal Pitch'
      })
    )
    expect(advanced.phase).equals('ready')
    expect(advanced.session.liveData.linescore.offense.first ?? null).equals(
      null
    )
    expect(advanced.session.liveData.linescore.offense.second?.id).equals(2)
  })

  it('posts a hit batter’s Ball or Strike (in zone) as a pitch, and his own ball as a U pitch', function () {
    const before = iPride().session.liveData.linescore
    const ball = more(iPride(), { action: 'Hit by Pitch', inZone: false })
    expect(ball.log.at(-1)).deep.equals({
      type: 'result',
      eventType: 'hit_by_pitch',
      inZone: false
    })
    expect(ball.session.liveData.linescore.balls).equals(before.balls + 1)
    const strike = more(iPride(), { action: 'Hit by Pitch', inZone: true })
    expect(strike.log.at(-1)).deep.include({ inZone: true })
    expect(strike.session.liveData.linescore.strikes).equals(before.strikes + 1)
    const own = iPride()
    own.session.liveData.linescore.strikes = 2
    const out = more(own, { action: OWN_BALL })
    expect(out.log.at(-1)).deep.equals({ type: 'pitch', call: 'U' })
    // Baseball has no own-ball row: the event changes nothing.
    const baseball = initial()
    expect(more(baseball, { action: OWN_BALL })).equals(baseball)
  })

  it('reads a Ball / Strike submenu key as a hit batter’s pitch', function () {
    expect(moreInputOf('hit-ball')).deep.equals({
      action: 'Hit by Pitch',
      inZone: false
    })
    expect(moreInputOf('hit-strike')).deep.equals({
      action: 'Hit by Pitch',
      inZone: true
    })
    expect(moreInputOf('2')).deep.equals({
      action: 'Put Batter on Base',
      base: 2
    })
    expect(moreInputOf('Balk')).deep.equals({ action: 'Balk' })
  })
})
