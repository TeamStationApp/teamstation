import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  after,
  ball,
  bases,
  close,
  F,
  game,
  outs,
  play,
  runs,
  strike,
  strikeout,
  walk
} from '../../test/scoringGames'
import type { ScoringAction } from './actions'
import { applyAction, applyActions } from './apply'
import { setupOf } from './state'

const pitch = (call: 'B' | 'C' | 'S' | 'F' | 'T' | 'L'): ScoringAction => ({
  type: 'pitch',
  call
})
const count = (state: ReturnType<typeof game>): string => {
  const line = state.liveData.linescore
  return `${line.balls}-${line.strikes}`
}

describe('applying pitches', function () {
  it('keeps override setup when an in-place pitch is refused, and clears it on success', () => {
    const state = game()
    state.overrideLineupSetup = true
    state.overridePlayStarted = true
    state.awaitingBatter = { teamId: 'team-away', dueIndex: 0, duePlayerId: 1 }
    const refused = applyAction(state, ball, { inPlace: true })
    expect(refused.problems[0].message).includes('batter due is on base')
    expect(state.overrideLineupSetup).equals(true)
    expect(state.overridePlayStarted).equals(true)
    state.awaitingBatter = null
    const accepted = applyAction(state, ball, { inPlace: true })
    expect(accepted.problems).deep.equals([])
    expect(accepted.state.overrideLineupSetup).equals(undefined)
    expect(accepted.state.overridePlayStarted).equals(undefined)
  })
  it('reuses an existing identity on its own side without changing its profile or order', () => {
    for (const active of [true, false]) {
      const state = game()
      if (!active)
        state.liveData.boxscore.teams.away.players =
          state.liveData.boxscore.teams.away.players.filter(id => id !== 9)
      const profile = structuredClone(state.gameData.players[9])
      const result = applyAction(state, {
        type: 'lineup',
        kind: 'addPlayer',
        side: 'away',
        player: 9,
        name: 'Babe Ruth',
        jersey: '99',
        nextBatter: 2
      })
      expect(result.problems).deep.equals([])
      expect(result.state.gameData.players[9]).deep.equals(profile)
      expect(
        result.state.liveData.boxscore.teams.away.players.filter(id => id === 9)
      ).length(1)
      expect(
        result.state.liveData.boxscore.teams.away.battingOrder
      ).deep.equals(state.liveData.boxscore.teams.away.battingOrder)
      expect(result.state.liveData.linescore.offense.batter?.id).equals(1)
      const refused = applyAction(state, {
        type: 'lineup',
        kind: 'addPlayer',
        side: 'home',
        player: 9
      })
      expect(refused.problems[0].message).equals(
        'Player belongs to the other team'
      )
      expect(refused.state).deep.equals(state)
    }
  })

  it('refuses adding a player before a persistent id has been supplied', () => {
    const state = game()
    const result = applyAction(state, {
      type: 'lineup',
      kind: 'addPlayer',
      side: 'home',
      name: 'Mike Trout'
    })
    expect(result.problems[0].code).equals('malformed')
    expect(result.state).deep.equals(state)
  })

  it('moves the count for each call', function () {
    let state = game()
    const seen: string[] = []
    for (const call of ['B', 'C', 'S'] as const) {
      state = after(state, pitch(call))
      seen.push(count(state))
    }
    expect(seen).deep.equals(['1-0', '1-1', '1-2'])
    expect(count(after(state, pitch('F')))).equals('1-2')
    expect(count(after(game(), pitch('F')))).equals('0-1')
    const pitches = state.liveData.plays.currentPlay!.playEvents
    expect(pitches.map(event => event.details.code)).deep.equals([
      'B',
      'C',
      'S'
    ])
    // Each pitch carries the count it left.
    expect(pitches.map(event => event.count)).deep.equals([
      { balls: 1, strikes: 0, outs: 0 },
      { balls: 1, strikes: 1, outs: 0 },
      { balls: 1, strikes: 2, outs: 0 }
    ])
    expect(state.liveData.boxscore.teams.home.pitchCounts[F.P]).equals(3)
  })

  it('strikes out on a foul tip or a foul bunt with two strikes', function () {
    for (const call of ['T', 'L'] as const) {
      const state = after(game(), strike, strike, pitch(call), close)
      expect(outs(state), call).equals(1)
      expect(state.liveData.plays.allPlays[0].result.eventType).equals(
        'strikeout'
      )
    }
  })

  it('walks on ball four and forces the runner on first to second', function () {
    let state = walk(game())
    expect(bases(state)).deep.equals([1, null, null])
    const first = state.liveData.plays.allPlays[0]
    expect(first.result).includes({ event: 'Walk', eventType: 'walk' })
    expect(first.about.isComplete).equals(true)
    state = walk(state)
    expect(bases(state)).deep.equals([2, 1, null])
    expect(runs(state)).equals(0)
  })

  it('scores the forced runner with bases loaded, batted in', function () {
    let state = game()
    for (let i = 0; i < 4; i++) state = walk(state)
    expect(bases(state)).deep.equals([4, 3, 2])
    expect(runs(state)).equals(1)
    const fourth = state.liveData.plays.allPlays[3]
    expect(fourth.result.rbi).equals(1)
    expect(fourth.runners.map(r => r.movement.end)).deep.equals([1, 2, 3, 4])
    expect(fourth.runners[3].movement.runScored).equals(true)
  })

  it('is an out on strike three, and a foul with two strikes adds no strike', function () {
    let state = after(game(), strike, strike, pitch('F'), pitch('F'))
    expect(count(state)).equals('0-2')
    state = after(state, strike, close)
    expect(outs(state)).equals(1)
    const out = state.liveData.plays.allPlays[0]
    expect(out.runners[0].movement).includes({ isOut: true, outNumber: 1 })
    expect(out.result.event).equals('Strikeout')
  })

  it('brings up the next batter once per appearance', function () {
    let state = game()
    expect(state.liveData.plays.currentPlay!.about.atBatIndex).equals(0)
    expect(state.liveData.linescore.offense.batter!.id).equals(1)
    state = strikeout(state)
    expect(state.liveData.plays.currentPlay!.about.atBatIndex).equals(1)
    expect(state.liveData.linescore.offense.batter!.id).equals(2)
    expect(state.liveData.plays.allPlays).length(1)
    expect(count(state)).equals('0-0')
    state = after(state, ball)
    expect(state.liveData.plays.currentPlay!.about.atBatIndex).equals(1)
  })

  it('ends the half on the third out and starts the other side', function () {
    let state = game()
    for (let i = 0; i < 3; i++) state = strikeout(state)
    const line = state.liveData.linescore
    expect(line.isTopInning).equals(false)
    expect(line.inningState).equals('Bottom')
    expect(outs(state)).equals(0)
    expect(line.offense.batter!.id).equals(10)
    expect(line.defense.P!.id).equals(1)
    for (let i = 0; i < 3; i++) state = strikeout(state)
    expect(state.liveData.linescore.currentInning).equals(2)
    expect(state.liveData.linescore.currentInningOrdinal).equals('2nd')
    expect(state.liveData.linescore.offense.batter!.id).equals(4)
  })
})

describe('applying plate-appearance results', function () {
  it('hits a single: batter to first, a hit for the side', function () {
    const applied = play(
      game(),
      {
        type: 'ballInPlay',
        contact: 'swing',
        launchAngle: 15,
        location: { x: 5, z: -60 },
        fielder: F.CF
      },
      { type: 'result', eventType: 'single' }
    )
    const state = applied.state
    expect(bases(state)).deep.equals([1, null, null])
    expect(state.liveData.linescore.teams.away.hits).equals(1)
    const current = state.liveData.plays.currentPlay!
    expect(current.hitData).deep.includes({
      launchAngle: 15,
      trajectory: 'Line Drive',
      coordinates: { x: 5, z: -60 }
    })
    expect(current.playEvents.at(-1)!.details).deep.equals({
      call: { code: 'X', description: 'Ball in Play' },
      code: 'X',
      description: 'Ball in Play',
      isInPlay: true
    })
    expect(current.result).includes({ event: 'Single', eventType: 'single' })
    // Nobody left to decide: the play waits only to be closed.
    const closed = after(state, close)
    expect(closed.liveData.plays.allPlays[0].about.isComplete).equals(true)
    expect(closed.liveData.linescore.offense.batter!.id).equals(2)
  })

  it('closes a decided play by itself when the next pitch comes', function () {
    let state = after(game(), { type: 'result', eventType: 'double' }, ball)
    expect(state.liveData.plays.allPlays[0].result.eventType).equals('double')
    expect(bases(state)).deep.equals([null, 1, null])
    expect(count(state)).equals('1-0')
    state = after(state, { type: 'result', eventType: 'triple' })
    expect(runs(state)).equals(0)
    expect(state.homeQueue).deep.equals([1])
  })

  it('offers no out-of-the-park home run on a bunt', function () {
    const applied = applyActions(game(), [
      { type: 'ballInPlay', contact: 'bunt' },
      { type: 'result', eventType: 'home_run' }
    ])
    expect(applied.problems[0].message).equals('A bunt cannot be a home run')
    expect(
      applied.state.liveData.plays.currentPlay!.playEvents.at(-1)!.details
        .description
    ).equals('Bunt in Play')
  })

  it('scores everyone on a home run past the wall', function () {
    const state = after(
      walk(game()),
      {
        type: 'ballInPlay',
        contact: 'swing',
        launchAngle: 30,
        location: { x: 0, z: -130 }
      },
      { type: 'result', eventType: 'home_run' },
      close
    )
    expect(runs(state)).equals(2)
    const hr = state.liveData.plays.allPlays[1]
    expect(hr.source.teamstation.homeRunKind).equals('out-of-park')
    expect(hr.result.rbi).equals(2)
    expect(bases(state)).deep.equals([null, null, null])
  })

  it('calls a home run inside the fence in the park, and keeps no kind on other hits', function () {
    const inside = after(
      game(),
      {
        type: 'ballInPlay',
        contact: 'swing',
        launchAngle: 20,
        location: { x: 0, z: -100 },
        fielder: F.CF,
        landingHeight: 2
      },
      { type: 'result', eventType: 'home_run' },
      close
    )
    expect(inside.liveData.plays.allPlays[0].source.teamstation).includes({
      homeRunKind: 'in-park',
      landingHeight: 2
    })
    const hit = after(
      game(),
      {
        type: 'ballInPlay',
        contact: 'swing',
        launchAngle: 20,
        location: { x: 0, z: -130 },
        landingHeight: 2
      },
      { type: 'result', eventType: 'double' }
    )
    expect(
      hit.liveData.plays.currentPlay!.source.teamstation
    ).not.to.have.any.keys('homeRunKind', 'landingHeight')
  })

  it("refuses a fielder's choice with nobody on base", function () {
    const applied = applyAction(game(), {
      type: 'result',
      eventType: 'fielders_choice'
    })
    expect(applied.problems[0].code).equals('illegal')
    expect(applied.state).equals(applied.state)
  })

  it('makes the catch an out at once, and a caught foul says so', function () {
    const state = after(
      game(),
      {
        type: 'ballInPlay',
        contact: 'swing',
        launchAngle: 50,
        location: { x: 30, z: 5 },
        fielder: F['1B']
      },
      { type: 'result', eventType: 'field_out', outBy: 'catch' },
      close
    )
    expect(outs(state)).equals(1)
    const caught = state.liveData.plays.allPlays[0]
    expect(caught.source.teamstation).includes({
      outSubtype: 'Ball Caught',
      foulCaught: true
    })
    expect(caught.result.description).equals('Foul ball caught')
    expect(caught.runners[0].credits.map(c => c.credit)).deep.equals([
      'f_putout'
    ])
  })

  it('awards first on a hit by pitch, an intentional walk and interference', function () {
    for (const [eventType, label] of [
      ['hit_by_pitch', 'Hit by Pitch'],
      ['intent_walk', 'Intentional Walk'],
      ['catcher_interference', "Catcher's Interference"]
    ] as const) {
      const state = after(walk(game()), { type: 'result', eventType }, close)
      expect(bases(state), eventType).deep.equals([2, 1, null])
      const award = state.liveData.plays.allPlays[1]
      expect(award.result).includes({ event: label, eventType })
      expect(award.playEvents.at(-1)!.isPitch).equals(
        eventType === 'hit_by_pitch'
      )
    }
  })

  it('puts the batter on a base by hand, only with the bases empty', function () {
    const state = after(
      game(),
      { type: 'result', eventType: 'manual_placement', base: '2B' },
      close
    )
    expect(bases(state)).deep.equals([null, 1, null])
    expect(state.liveData.plays.allPlays[0].result.eventType).equals(
      'manual_placement'
    )
    const refused = applyAction(state, {
      type: 'result',
      eventType: 'manual_placement'
    })
    expect(refused.problems[0].message).equals('Requires empty bases')
  })

  it('refuses a batted-ball result without the ball in play being a batted ball', function () {
    const inPlay = after(game(), { type: 'ballInPlay', contact: 'swing' })
    expect(
      applyAction(inPlay, { type: 'result', eventType: 'hit_by_pitch' })
        .problems[0].message
    ).equals('A ball in play needs a batted-ball result')
    const refined = applyAction(inPlay, {
      type: 'ballInPlay',
      contact: 'swing',
      launchAngle: 20,
      location: { x: 1, z: -50 }
    })
    expect(refined.problems).deep.equals([])
    const events = refined.state.liveData.plays.currentPlay!.playEvents
    expect(events.filter(event => event.isPitch)).length(1)
    expect(
      refined.state.liveData.plays.currentPlay!.hitData?.launchAngle
    ).equals(20)
    expect(
      applyAction(inPlay, { type: 'ballInPlay', contact: 'bunt' }).problems[0]
        .message
    ).equals('The ball is already in play as a different contact')
    expect(applyAction(inPlay, ball).problems[0].message).equals(
      'A ball in play needs its result'
    )
    expect(
      applyAction(inPlay, {
        type: 'ballInPlay',
        contact: 'swing',
        fielder: 3
      }).problems[0].code
    ).equals('unknownPlayer')
    expect(
      applyAction(game(), {
        type: 'ballInPlay',
        contact: 'swing',
        fielder: 3
      }).problems[0].message
    ).equals('That player is not in the field')
  })

  it('refuses a pitch while a play is still being decided', function () {
    const state = after(game(), { type: 'result', eventType: 'field_out' })
    const refused = applyAction(state, ball)
    expect(refused.problems).deep.equals([
      { code: 'notNow', message: 'Finish the current play first' }
    ])
    expect(refused.state).equals(state)
    expect(refused.transitions).deep.equals([])
  })

  it('answers an action it cannot read with a problem', function () {
    const state = game()
    const nope: unknown = { type: 'nope' }
    const refused = applyAction(state, nope as ScoringAction)
    expect(refused.problems[0].code).equals('unknownAction')
    expect(refused.state).equals(state)
  })
})

describe('applying lineup changes', function () {
  afterEach(function () {
    // On a tree without the side guard either refusal case pollutes the
    // prototype; keep that from leaking into later tests.
    delete (Object.prototype as Record<string, unknown>).battingOrder
  })

  it('substitutes a player into the same slot and position', function () {
    let state = after(game(), {
      type: 'lineup',
      kind: 'addPlayer',
      player: 19,
      side: 'home',
      name: '  New Kid ',
      jersey: '42'
    })
    const kid = state.liveData.boxscore.teams.home.players.at(-1)!
    expect(state.gameData.players[kid]).includes({
      fullName: 'New Kid',
      id: 19,
      local: true,
      jersey: '42'
    })
    state = after(state, {
      type: 'lineup',
      kind: 'substitute',
      side: 'home',
      player: kid,
      replaces: F.SS
    })
    const home = state.liveData.boxscore.teams.home
    expect(home.battingOrder).length(9)
    expect(home.battingOrder[4]).equals(kid)
    expect(home.defense.SS).equals(kid)
    expect(state.liveData.linescore.defense.SS!.id).equals(kid)
  })

  it('refuses a player in two positions and moves one who changes position', function () {
    const twice = setupOf(game())
    twice.sides.home.defense.SS = F['2B']
    const refused = applyAction(game(), {
      type: 'lineup',
      kind: 'roster',
      setup: twice
    })
    expect(refused.problems[0].message).equals(
      'Hosts has an invalid or duplicate defender.'
    )
    const moved = after(game(), {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'SS',
      player: F['2B']
    })
    expect(moved.liveData.boxscore.teams.home.defense).includes({
      SS: F['2B'],
      '2B': null
    })
  })

  it('sets a batting order and brings up whoever is due in it', function () {
    const reverse: ScoringAction = {
      type: 'lineup',
      kind: 'battingOrder',
      side: 'away',
      order: [9, 8, 7, 6, 5, 4, 3, 2, 1]
    }
    // Before the game nobody is due: the new order bats from its top.
    expect(after(game(), reverse).liveData.linescore.offense.batter!.id).equals(
      9
    )
    const state = after(after(game(), ball), reverse)
    expect(state.liveData.linescore.offense.batter!.id).equals(1)
    const next = strikeout(state)
    expect(next.liveData.linescore.offense.batter!.id).equals(9)
  })

  it('turns the batter around before the first pitch only', function () {
    const state = after(game(), {
      type: 'lineup',
      kind: 'batterSide',
      batSide: 'L'
    })
    expect(state.liveData.plays.currentPlay!.matchup.batSide.code).equals('L')
    const late = applyAction(after(state, ball), {
      type: 'lineup',
      kind: 'batterSide',
      batSide: 'R'
    })
    expect(late.problems[0].code).equals('notNow')
  })

  it('asks for the pieces a lineup change needs', function () {
    for (const action of [
      { type: 'lineup', kind: 'battingOrder' },
      { type: 'lineup', kind: 'battingOrder', side: 'home' },
      { type: 'lineup', kind: 'position', side: 'home' },
      { type: 'lineup', kind: 'substitute', side: 'home', player: 3 },
      { type: 'lineup', kind: 'roster', side: 'home' }
    ] as ScoringAction[])
      expect(applyAction(game(), action).problems[0].code).equals('malformed')
    for (const side of ['__proto__', 'constructor'])
      expect(
        applyAction(game(), {
          type: 'lineup',
          kind: 'battingOrder',
          side,
          order: [1]
        } as unknown as ScoringAction).problems[0]
      ).deep.equals({
        code: 'malformed',
        message: `lineup: Expected one of: "away" | "home", got "${side}" at .side`
      })
  })

  it('refuses a side that is neither team and leaves Object.prototype alone', function () {
    const state = game()
    state.deferredLineups = [
      { type: 'lineup', kind: 'battingOrder', side: '__proto__', order: [1] }
    ] as never
    const closedPlay = strikeout(state)
    expect(closedPlay.lineupWarning).match(/Say which team$/)
    const blank: Record<string, unknown> = {}
    expect(blank.battingOrder).equals(undefined)
  })

  it('makes a lineup change wait for the play being decided', function () {
    const state = after(game(), { type: 'result', eventType: 'field_out' })
    expect(
      applyAction(state, {
        type: 'lineup',
        kind: 'batterSide',
        batSide: 'L'
      }).problems[0].message
    ).equals('Finish the current play first')
  })

  it('waits for a lineup change when the batter due is on base', function () {
    let state = game()
    // Nine walks put the whole order through; the tenth batter due is on base.
    for (let i = 0; i < 3; i++) state = walk(state)
    state = after(state, {
      type: 'lineup',
      kind: 'battingOrder',
      side: 'away',
      order: [4, 1, 2, 3, 5, 6, 7, 8, 9]
    })
    expect(state.liveData.linescore.offense.batter!.id).equals(4)
    state = strikeout(state)
    expect(state.awaitingBatter).deep.equals({
      teamId: 'team-away',
      dueIndex: 1,
      duePlayerId: 1
    })
    expect(state.liveData.plays.currentPlay).equals(null)
    expect(applyAction(state, ball).problems[0].message).equals(
      'The batter due is on base: change the lineup first'
    )
    state = after(state, {
      type: 'lineup',
      kind: 'roster',
      setup: setupOf(state),
      nextBatter: 5
    })
    expect(state.awaitingBatter).equals(null)
    expect(state.liveData.linescore.offense.batter!.id).equals(5)
  })
})

describe('a pinch runner who keeps the batting order (U3)', function () {
  const runner = (
    player: number,
    base: '1B' | '2B' | '3B' = '1B',
    side: 'away' | 'home' = 'away'
  ): ScoringAction => ({ type: 'lineup', kind: 'runner', side, base, player })
  /** Player 1 walked by the starter, who then left; Freeman (19) on the bench. */
  const walked = (): ReturnType<typeof game> =>
    after(
      walk(game()),
      {
        type: 'lineup',
        kind: 'addPlayer',
        player: 19,
        side: 'away',
        name: 'Freeman'
      },
      {
        type: 'lineup',
        kind: 'addPlayer',
        player: 20,
        side: 'home',
        name: 'Cole'
      },
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'home',
        player: 20,
        replaces: F.P
      }
    )

  it('saves no play when the half is ended by hand after only a courtesy runner', function () {
    const state = walked()
    const plays = state.liveData.plays.allPlays.length
    const order = state.liveData.boxscore.teams.away.battingIndex
    const ended = after(state, runner(19), {
      type: 'gameFlow',
      kind: 'endHalf',
      keepAtBat: true
    })
    expect(ended.liveData.linescore.isTopInning).equals(false)
    expect(ended.liveData.plays.allPlays).length(plays)
    expect(ended.liveData.boxscore.teams.away.battingIndex).equals(order)
  })

  it("puts him on the base and gives him the runner's charges, and nothing else changes", function () {
    const state = walked()
    const before = state.liveData.boxscore.teams
    // He is on the side's roster for the game, whether or not he was before.
    state.liveData.boxscore.teams.away.players =
      state.liveData.boxscore.teams.away.players.filter(id => id !== 19)
    const applied = play(state, runner(19))
    const ran = applied.state
    expect(bases(ran)).deep.equals([19, null, null])
    expect(ran.liveData.boxscore.teams.away.players).includes(19)
    expect(ran.liveData.boxscore.teams.away.battingOrder).deep.equals(
      before.away.battingOrder
    )
    expect(ran.liveData.boxscore.teams.away.defense).deep.equals(
      before.away.defense
    )
    expect(ran.liveData.boxscore.teams.home).deep.equals(before.home)
    expect(ran.liveData.linescore.offense.batter!.id).equals(2)
    expect(
      ran.liveData.linescore.offense.responsiblePitcher?.first
    ).deep.equals({ id: F.P, fullName: 'Player 1' })
    expect(applied.transitions).deep.equals([
      { type: 'batterChanged', batter: 2 }
    ])
    const events = ran.liveData.plays.currentPlay!.playEvents.filter(
      event => event.details.code === 'ts_courtesy_runner'
    )
    expect(events).deep.equals([
      {
        index: ran.liveData.plays.currentPlay!.playEvents.length - 1,
        isPitch: false,
        type: 'action',
        details: {
          description:
            'Pinch-runner Freeman runs for Player 1; the batting order is unchanged',
          code: 'ts_courtesy_runner'
        },
        isSubstitution: false,
        replacedPlayer: { id: 1, fullName: 'Player 1' },
        count: { balls: 0, strikes: 0, outs: 0 },
        player: { id: 19, fullName: 'Freeman' }
      }
    ])
    // His run is charged to the starter who put the man on base.
    const homer = after(
      ran,
      { type: 'ballInPlay', contact: 'swing', fielder: F.CF },
      { type: 'result', eventType: 'home_run' },
      close
    )
    const scored = homer.liveData.plays.allPlays
      .at(-1)!
      .runners.find(entry => entry.details.runner.id === 19)!
    expect(scored.movement.runScored).equals(true)
    expect(scored.details.responsiblePitcher!.id).equals(F.P)
    expect(runs(homer)).equals(2)
  })

  it('waits for the play being decided, and refuses the side in the field or an empty base', function () {
    const state = walked()
    const pending = after(state, { type: 'result', eventType: 'field_out' })
    expect(applyAction(pending, runner(19)).problems[0]).deep.equals({
      code: 'notNow',
      message: 'Finish the current play first'
    })
    expect(
      applyAction(state, runner(20, '1B', 'home')).problems[0]
    ).deep.equals({
      code: 'illegal',
      message: 'A pinch runner runs for the side at bat'
    })
    const empty = applyAction(state, runner(19, '2B'))
    expect(empty.problems[0]).deep.equals({
      code: 'illegal',
      message: 'Nobody is on 2B'
    })
    expect(empty.state).equals(state)
    expect(
      applyAction(state, { type: 'lineup', kind: 'runner', side: 'away' })
        .problems[0].code
    ).equals('malformed')
    expect(applyAction(state, runner(F.SS)).problems[0]).deep.equals({
      code: 'unknownPlayer',
      message: `Player ${F.SS} is not on the side at bat`
    })
    expect(applyAction(state, runner(2)).problems[0]).deep.equals({
      code: 'illegal',
      message: 'Player 2 is already batting or on base'
    })
  })
})

describe('applying in place', function () {
  it('changes the given game rather than a copy, to the same result', function () {
    const kept = after(game(), ball)
    const before = JSON.stringify(kept)
    const copied = applyAction(kept, pitch('C'))
    expect(JSON.stringify(kept)).equals(before)
    const own = JSON.parse(before) as typeof kept
    const inPlace = applyAction(own, pitch('C'), { inPlace: true })
    expect(inPlace.state).equals(own)
    expect(count(own)).equals('1-1')
    expect(JSON.stringify(inPlace.state)).equals(JSON.stringify(copied.state))
    expect(inPlace.transitions).deep.equals(copied.transitions)
  })
})

describe('after the third out', function () {
  /** Bases loaded — 1 on third, 2 on second, 3 on first — and two out. */
  function loadedTwoOut(): ReturnType<typeof game> {
    return strikeout(strikeout(walk(walk(walk(game())))))
  }
  const caught: ScoringAction[] = [
    {
      type: 'ballInPlay',
      contact: 'swing',
      trajectory: 'popup',
      fielder: F.LF
    },
    { type: 'result', eventType: 'field_out', outBy: 'catch' }
  ]

  it('refuses a run after a catch makes it, and keeps the score', function () {
    const state = after(loadedTwoOut(), ...caught)
    expect(outs(state)).equals(3)
    const run = applyAction(state, {
      type: 'runnerMovement',
      runner: 1,
      to: 'home'
    })
    expect(run.problems).deep.equals([
      {
        code: 'illegal',
        message: `The third out ended the half: ${state.gameData.players[1].fullName} cannot score`
      }
    ])
    expect(runs(run.state)).equals(runs(state))
  })

  it('refuses an advance after a ground out at first makes it', function () {
    const state = after(
      loadedTwoOut(),
      { type: 'ballInPlay', contact: 'swing', fielder: F.SS },
      { type: 'result', eventType: 'field_out', outBy: 'throw' },
      {
        type: 'runnerMovement',
        runner: 6,
        to: '1B',
        out: true,
        reason: 'Throw Out',
        fielders: [F.SS, F['1B']]
      }
    )
    expect(outs(state)).equals(3)
    const advance = applyAction(state, {
      type: 'runnerMovement',
      runner: 2,
      to: '3B'
    })
    expect(advance.problems.map(problem => problem.message)).deep.equals([
      `The third out ended the half: ${state.gameData.players[2].fullName} cannot advance`
    ])
  })

  it('replays a stored run after the third out as it was saved', function () {
    const state = after(loadedTwoOut(), ...caught)
    const run = applyAction(
      state,
      { type: 'runnerMovement', runner: 1, to: 'home' },
      { replay: true }
    )
    expect(run.problems).deep.equals([])
    expect(runs(run.state)).equals(runs(state) + 1)
  })

  it('counts a run that crossed before a tag third out', function () {
    const state = after(
      strikeout(strikeout(walk(walk(walk(game()))))),
      { type: 'ballInPlay', contact: 'swing', fielder: F.LF },
      { type: 'result', eventType: 'single' },
      { type: 'runnerMovement', runner: 1, to: 'home' },
      {
        type: 'runnerMovement',
        runner: 6,
        to: '2B',
        out: true,
        reason: 'Throw Out',
        fielders: [F.LF, F['2B']]
      }
    )
    expect(outs(state)).equals(3)
    expect(runs(state)).equals(1)
  })
})
