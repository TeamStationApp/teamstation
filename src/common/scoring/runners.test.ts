import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  after,
  ball,
  bases,
  close,
  endHalf,
  F,
  game,
  outs,
  play,
  runs,
  single,
  strike,
  strikeout,
  walk
} from '../../test/scoringGames'
import { gumboViolations } from '../gumbo/validate'
import { eventTypeName } from '../gumboEventTypes'
import type { GumboPlay } from '../gumboPlay'
import type { ScoringAction } from './actions'
import { applyAction } from './apply'
import { currentDocumentOf, documentOf } from './document'
import { homeBackProposal } from './rules'
import type { GameState } from './state'
import { setupOf } from './state'

const move = (
  runner: number,
  to: 'batter' | '1B' | '2B' | '3B' | 'home',
  extra: Partial<Extract<ScoringAction, { type: 'runnerMovement' }>> = {}
): ScoringAction => ({ type: 'runnerMovement', runner, to, ...extra })
const out = (
  runner: number,
  to: 'batter' | '1B' | '2B' | '3B' | 'home',
  fielders: number[],
  reason?: Extract<ScoringAction, { type: 'runnerMovement' }>['reason']
): ScoringAction => ({
  type: 'runnerMovement',
  runner,
  to,
  out: true,
  fielders,
  ...(reason == null ? {} : { reason })
})
const result = (
  eventType: Extract<ScoringAction, { type: 'result' }>['eventType'],
  extra: Partial<Extract<ScoringAction, { type: 'result' }>> = {}
): ScoringAction => ({ type: 'result', eventType, ...extra })

interface StoredRunner {
  movement: { end: string | null }
  details: { runner: { fullName: string }; movementReason: string | null }
}
function runnersOf(play: GumboPlay): StoredRunner[] {
  return (play.runners ?? []) as unknown as StoredRunner[]
}

function twoOuts(state: GameState): GameState {
  return strikeout(strikeout(state))
}

describe('runners on a hit', function () {
  it('forces the runner on first to second on a single', function () {
    const state = single(walk(game()))
    expect(bases(state)).deep.equals([2, 1, null])
    const records = state.liveData.plays.currentPlay!.runners
    expect(records.map(r => [r.details.runner.id, r.movement.end])).deep.equals(
      [
        [1, 2],
        [2, 1]
      ]
    )
  })

  it('auto-advances an unforced runner second to third on a single (first open)', function () {
    // Batter on first steals second; next single — he is not forced.
    let state = after(single(game()), close, {
      type: 'baseRunning',
      kind: 'steal',
      runner: 1
    })
    expect(bases(state)).deep.equals([null, 1, null])
    state = single(state)
    expect(bases(state)).deep.equals([2, null, 1])
    const pending = state.pending!.movements.find(m => m.playerId === 1)!
    expect(pending).includes({
      start: 2,
      from: 2,
      to: 3,
      offeredTo: 3,
      force: false
    })
    const onHit = state.liveData.plays.currentPlay!.runners.filter(
      r => r.details.movementReason === 'Single'
    )
    expect(onHit.map(r => [r.details.runner.id, r.movement.end])).deep.equals([
      [1, 3],
      [2, 1]
    ])
  })

  it('auto-advances the trailer to third when the lead scores on a single', function () {
    // Two walks, both steal up: R1 on third, R2 on second.
    let state = walk(walk(game()))
    state = after(
      state,
      { type: 'baseRunning', kind: 'steal', runner: 1 },
      { type: 'baseRunning', kind: 'steal', runner: 2 }
    )
    expect(bases(state)).deep.equals([null, 2, 1])
    state = single(state)
    expect(state.homeQueue).deep.equals([1])
    expect(bases(state)).deep.equals([3, null, 2])
    const trailer = state.pending!.movements.find(m => m.playerId === 2)!
    expect(trailer).includes({
      start: 2,
      from: 2,
      to: 3,
      offeredTo: 3,
      force: false
    })
    state = after(state, move(1, 'home'))
    expect(bases(state)).deep.equals([3, null, 2])
    expect(runs(state)).equals(1)
  })

  it('still auto-advances an unforced multi-base runner on a double', function () {
    const state = after(
      single(game()),
      close,
      {
        type: 'ballInPlay',
        contact: 'swing',
        fielder: F.CF
      },
      result('double')
    )
    expect(bases(state)).deep.equals([null, 2, 1])
  })

  it('undoes an auto-advanced unforced runner with no advance row', function () {
    let state = after(single(game()), close, {
      type: 'baseRunning',
      kind: 'steal',
      runner: 1
    })
    state = single(state)
    expect(bases(state)).deep.equals([2, null, 1])
    const advanced = state.liveData.plays.currentPlay!.runners.filter(
      r => r.details.runner.id === 1 && r.details.movementReason === 'Single'
    )
    expect(advanced.map(r => r.movement.end)).deep.equals([3])
    state = after(state, move(1, '2B'))
    expect(bases(state)).deep.equals([2, 1, null])
    const onHit = state.liveData.plays.currentPlay!.runners.filter(
      r => r.details.movementReason === 'Single'
    )
    expect(onHit.map(r => [r.details.runner.id, r.movement.end])).deep.equals([
      [2, 1]
    ])
  })

  it('refuses to send a forced runner back after a single', function () {
    const state = single(walk(game()))
    expect(bases(state)).deep.equals([2, 1, null])
    expect(applyAction(state, move(1, '1B')).problems[0].message).equals(
      'A runner cannot go back'
    )
  })

  it('retreats the trailer to second while the lead waits at home', function () {
    // R1 on third, R2 on second; single sends R1 home and R2 to third.
    let state = walk(walk(game()))
    state = after(
      state,
      { type: 'baseRunning', kind: 'steal', runner: 1 },
      { type: 'baseRunning', kind: 'steal', runner: 2 }
    )
    state = single(state)
    expect(state.homeQueue).deep.equals([1])
    expect(bases(state)).deep.equals([3, null, 2])
    state = after(state, move(2, '2B'))
    expect(bases(state)).deep.equals([3, 2, null])
    expect(state.homeQueue).deep.equals([1])
    const onHit = state.liveData.plays.currentPlay!.runners.filter(
      r => r.details.movementReason === 'Single'
    )
    expect(onHit.map(r => [r.details.runner.id, r.movement.end])).deep.equals([
      [3, 1]
    ])
  })

  it('refuses hit-offer retreat when the batter has taken the start base', function () {
    // Steal → single auto-advances R1 to third; batter then takes second.
    let state = after(single(game()), close, {
      type: 'baseRunning',
      kind: 'steal',
      runner: 1
    })
    state = single(state)
    expect(bases(state)).deep.equals([2, null, 1])
    state = after(state, move(2, '2B'))
    expect(bases(state)).deep.equals([null, 2, 1])
    expect(applyAction(state, move(1, '2B')).problems[0].message).equals(
      'That base is occupied. Move the lead runner first.'
    )
    expect(bases(state)).deep.equals([null, 2, 1])
  })

  it('re-takes a hit offer while the lead waits at home', function () {
    let state = walk(walk(game()))
    state = after(
      state,
      { type: 'baseRunning', kind: 'steal', runner: 1 },
      { type: 'baseRunning', kind: 'steal', runner: 2 }
    )
    state = single(state)
    expect(state.homeQueue).deep.equals([1])
    state = after(state, move(2, '2B'))
    expect(bases(state)).deep.equals([3, 2, null])
    state = after(state, move(2, '3B'))
    expect(bases(state)).deep.equals([3, null, 2])
    expect(state.homeQueue).deep.equals([1])
    // Re-take must leave the trailer unresolved so Home Back still works.
    expect(homeBackProposal(state)).not.equals(null)
    const trailer = state.pending!.movements.find(m => m.playerId === 2)!
    expect(trailer.resolved).equals(false)
  })

  it('stores auto-advance and undo plays without Gumbo violations', function () {
    const stamp = {
      setupBefore: setupOf(game()),
      actions: [] as ScoringAction[]
    }
    let advanced = after(single(game()), close, {
      type: 'baseRunning',
      kind: 'steal',
      runner: 1
    })
    advanced = after(single(advanced), close)
    const advancedPlay = documentOf(
      advanced,
      advanced.liveData.plays.allPlays.at(-1)!,
      { ...stamp, setupBefore: setupOf(advanced) }
    )
    expect(gumboViolations(advancedPlay)).deep.equals([])
    expect(
      runnersOf(advancedPlay).some(
        r =>
          r.details.runner.fullName === 'Player 1' &&
          r.movement.end === '3B' &&
          r.details.movementReason === 'r_adv_play'
      )
    ).equals(true)

    let undone = after(single(game()), close, {
      type: 'baseRunning',
      kind: 'steal',
      runner: 1
    })
    undone = after(single(undone), move(1, '2B'), close)
    const undonePlay = documentOf(
      undone,
      undone.liveData.plays.allPlays.at(-1)!,
      { ...stamp, setupBefore: setupOf(undone) }
    )
    expect(gumboViolations(undonePlay)).deep.equals([])
    expect(
      runnersOf(undonePlay).some(
        r => r.details.runner.fullName === 'Player 1' && r.movement.end === '3B'
      )
    ).equals(false)
  })

  it('sends a runner home on a double and waits to hear whether he was safe', function () {
    let state = after(walk(walk(game())), result('double'))
    expect(state.homeQueue).deep.equals([1])
    expect(bases(state)).deep.equals([null, 3, 2])
    state = after(state, move(1, 'home'))
    expect(runs(state)).equals(1)
    expect(state.homeQueue).deep.equals([])
    const scored = state.liveData.plays.currentPlay!
    expect(scored.result.rbi).equals(1)
    expect(scored.runners.at(-1)!.details.movementReason).equals('Safe at home')
  })

  it('puts the lead runner out at home with the fielders who made the play', function () {
    let state = after(walk(walk(game())), result('double'))
    state = after(state, out(1, 'home', [F.CF, F.SS, F.C]))
    expect(outs(state)).equals(1)
    expect(runs(state)).equals(0)
    const record = state.liveData.plays.currentPlay!.runners.at(-1)!
    expect(record.movement).includes({ isOut: true, end: 4, forceOut: false })
    expect(record.credits.map(c => [c.player?.id, c.credit])).deep.equals([
      [F.CF, 'f_assist'],
      [F.SS, 'f_assist'],
      [F.C, 'f_putout']
    ])
  })

  it('sends the lead runner back to third, and refuses when the runners behind him cannot give ground', function () {
    const onSecond = after(game(), result('double'))
    let state = after(onSecond, result('double'))
    expect(state.homeQueue).deep.equals([1])
    expect(applyAction(state, move(2, '3B')).problems[0].message).equals(
      'Decide the runner headed home first'
    )
    state = after(state, move(1, '3B', { reason: 'Back' }))
    expect(bases(state)).deep.equals([null, 2, 1])
    expect(state.homeQueue).deep.equals([])
    const blocked = after(walk(walk(game())), result('double'))
    expect(applyAction(blocked, move(1, '3B')).problems[0].message).equals(
      'The runners behind him cannot give ground'
    )
  })

  it('keeps an unforced runner from third at home once he has been called safe', function () {
    // Steal twice so the next single is an optional advance, third to home.
    let state = after(
      single(game()),
      close,
      { type: 'baseRunning', kind: 'steal', runner: 1 },
      { type: 'baseRunning', kind: 'steal', runner: 1 }
    )
    expect(bases(state)).deep.equals([null, null, 1])
    state = single(state)
    expect(state.homeQueue).deep.equals([1])
    const held = after(state, move(1, '3B', { reason: 'Back' }))
    expect(bases(held)).deep.equals([2, null, 1])
    expect(held.homeQueue).deep.equals([])
    expect(runs(held)).equals(0)
    state = after(state, move(1, 'home'))
    expect(runs(state)).equals(1)
    expect(bases(state)).deep.equals([2, null, null])
    expect(
      applyAction(state, move(1, '3B', { reason: 'Back' })).problems[0].message
    ).equals('That runner is not on the play')
    expect(bases(state)).deep.equals([2, null, null])
    expect(runs(state)).equals(1)
  })

  it('refuses to send back a runner who was forced', function () {
    let state = walk(walk(walk(game())))
    state = after(state, result('single'))
    expect(state.homeQueue).deep.equals([1])
    expect(applyAction(state, move(1, '3B')).problems[0].message).equals(
      'The runners behind him cannot give ground'
    )
  })

  it('only decides the lead runner headed home', function () {
    let state = after(walk(walk(game())), result('triple'))
    expect(state.homeQueue).deep.equals([1, 2])
    expect(applyAction(state, move(2, 'home')).problems[0].message).equals(
      'Decide the lead runner headed home first'
    )
    state = after(state, move(1, 'home'), move(2, 'home'))
    expect(runs(state)).equals(2)
  })
})

describe('outs and the third out', function () {
  it('ends the half when a runner is thrown out at third with two outs', function () {
    let state = twoOuts(single(game()))
    expect(outs(state)).equals(2)
    state = after(state, {
      type: 'baseRunning',
      kind: 'caught_stealing',
      runner: 1,
      to: '3B',
      fielders: [F.C, F['3B']]
    })
    expect(state.liveData.linescore.isTopInning).equals(false)
    const last = state.liveData.plays.allPlays.at(-1)!
    expect(last.result).includes({
      event: 'Runner out',
      eventType: 'caught_stealing_3b'
    })
  })

  it('lets a run stand that crossed before a third out that was no force', function () {
    let state = twoOuts(walk(walk(walk(game()))))
    expect(bases(state)).deep.equals([3, 2, 1])
    state = after(state, result('double'))
    expect(state.homeQueue).deep.equals([1, 2])
    state = after(
      state,
      move(1, 'home'),
      out(2, 'home', [F.CF, F.SS, F.C]),
      close
    )
    expect(runs(state)).equals(1)
    expect(state.liveData.linescore.isTopInning).equals(false)
    expect(state.liveData.plays.allPlays.at(-1)!.result.rbi).equals(1)
  })

  it('makes a forced third out at home score nothing and bat in nobody', function () {
    let state = twoOuts(walk(walk(walk(game()))))
    state = after(state, result('single'))
    expect(state.homeQueue).deep.equals([1])
    state = after(state, out(1, 'home', [F.LF, F.C]), close)
    expect(runs(state)).equals(0)
    const closed = state.liveData.plays.allPlays.at(-1)!
    expect(
      closed.runners.find(r => r.movement.isOut)!.movement.forceOut
    ).equals(true)
    expect(closed.result.rbi).equals(0)
  })

  it('discards a run the play counted before a forced third out', function () {
    let state = twoOuts(walk(walk(walk(game()))))
    state = after(state, result('single'))
    // A run the play already counted, as a correction during it would have.
    state.liveData.linescore.teams.away.runs += 1
    state.liveData.plays.currentPlay!.result.rbi = 1
    const applied = play(state, out(1, 'home', [F.LF, F.C]))
    expect(applied.state.liveData.linescore.teams.away.runs).equals(0)
    expect(
      applied.transitions.find(t => t.type === 'runsTakenBack')
    ).deep.equals({ type: 'runsTakenBack', runs: 1 })
    expect(applied.state.liveData.plays.allPlays.at(-1)!.result.rbi).equals(0)
  })

  it('credits a rundown to each fielder once', function () {
    let state = after(single(game()), close)
    state = after(state, {
      type: 'runnerMovement',
      runner: 1,
      to: '2B',
      out: true,
      reason: 'Caught Stealing',
      fielders: [F.C, F.SS, F['1B'], F.SS, F['1B']],
      locations: [
        { x: 0, z: 0 },
        { x: 1, z: -40 },
        { x: 20, z: -20 }
      ],
      runnerLocation: { x: 10, z: -30 }
    })
    const record = state.liveData.plays.currentPlay!.runners.at(-1)!
    expect(outs(state)).equals(1)
    expect(record.credits.map(c => [c.player?.id, c.credit])).deep.equals([
      [F.C, 'f_assist'],
      [F.SS, 'f_assist'],
      [F['1B'], 'f_assist'],
      [F['1B'], 'f_putout']
    ])
    const action =
      state.liveData.plays.currentPlay!.source.teamstation.runnerActions!.at(
        -1
      )!
    expect(action.defensiveRoute).length(5)
    expect(action.throwerLocation).deep.equals({ x: 0, z: 0 })
    expect(action.defenderLocation).deep.equals({ x: 10, z: -30 })
  })
})

describe('the batter on a ball in play', function () {
  it('waits for the throw that puts the batter out', function () {
    let state = after(
      game(),
      { type: 'ballInPlay', contact: 'swing', fielder: F.SS },
      result('field_out')
    )
    expect(outs(state)).equals(0)
    expect(applyAction(state, move(1, '1B')).problems[0].message).equals(
      'Say who put the batter out'
    )
    state = after(state, out(1, '1B', [F.SS, F['1B']]), close)
    expect(outs(state)).equals(1)
    const thrown = state.liveData.plays.allPlays[0]
    expect(thrown.runners[0].movement).includes({ forceOut: true, end: 1 })
    expect(thrown.result.event).equals('Ground Out')
  })

  it("gives the batter and the runners their bases on a fielder's choice", function () {
    let state = after(walk(game()), result('fielders_choice'))
    state = after(state, out(1, '2B', [F.SS, F['2B']]))
    expect(outs(state)).equals(1)
    state = after(state, move(2, '1B'))
    expect(bases(state)).deep.equals([2, null, null])
    const records = state.liveData.plays.currentPlay!.runners
    expect(records.at(-1)!.details.movementReason).equals("Fielder's Choice")
    expect(records.find(r => r.movement.isOut)!.movement.forceOut).equals(true)
  })

  it("keeps a runner behind the batter's base during the choice", function () {
    let state = after(walk(game()), result('fielders_choice'))
    expect(applyAction(state, move(2, 'batter')).problems[0].message).equals(
      'The batter must reach a base to be safe.'
    )
    state = after(state, move(2, '2B'))
    expect(applyAction(state, move(1, '2B')).problems[0].message).equals(
      'Choose a base ahead of the trailing runners.'
    )
    state = after(state, move(1, '3B'))
    expect(bases(state)).deep.equals([null, 2, 1])
  })

  it('lets the batter run on strike three not caught', function () {
    let state = after(game(), strike, strike, result('strikeout'))
    expect(state.liveData.linescore.strikes).equals(3)
    state = after(state, move(1, '1B'), close)
    expect(bases(state)).deep.equals([1, null, null])
    const play = state.liveData.plays.allPlays[0]
    expect(play.result).includes({ event: 'Strikeout', eventType: 'strikeout' })
    // Strike three the catcher dropped is a strike, not a ball in play.
    expect(play.playEvents.at(-1)!.details).deep.includes({
      code: 'S',
      isInPlay: false
    })
  })

  it('stands the batter on first after a dropped third strike until his call', function () {
    const dropped = after(game(), strike, strike, result('strikeout'))
    expect(bases(dropped)).deep.equals([1, null, null])
    expect(dropped.liveData.plays.currentPlay!.runners).deep.equals([])
    const safe = after(dropped, move(1, '1B'))
    const reached = safe.liveData.plays.currentPlay!.runners
    expect(reached.map(runner => runner.details.movementReason)).deep.equals([
      'Dropped Third Strike'
    ])
    const thrown = after(dropped, out(1, '1B', [F.C]))
    expect(outs(thrown)).equals(1)
    expect(bases(thrown)).deep.equals([null, null, null])
    const retired = thrown.liveData.plays.currentPlay!.runners[0]
    expect(retired.movement).includes({ start: 0, isOut: true, forceOut: true })
    expect(retired.details.movementReason).equals('Dropped Third Strike')
    expect(retired.credits.map(credit => credit.credit)).deep.equals([
      'f_putout'
    ])
  })

  it('keeps the lead runner on third until he advances on a dropped third strike', function () {
    const dropped = after(
      walk(walk(game())),
      move(1, '3B', { reason: 'Steal' }),
      move(2, '2B', { reason: 'Steal' }),
      strike,
      strike,
      result('strikeout')
    )
    for (const to of ['3B', 'home'] as const)
      expect(applyAction(dropped, move(2, to)).problems[0].code).equals(
        'illegal'
      )
    const advanced = after(dropped, move(1, 'home'), move(2, '3B'))
    expect(bases(advanced)).deep.equals([3, null, 2])
    expect(runs(advanced)).equals(1)
  })

  it('forces every runner on a dropped third strike with the bases loaded, and bats nobody in', function () {
    const loaded = walk(walk(walk(twoOuts(game()))))
    expect(bases(loaded)).deep.equals([5, 4, 3])
    const dropped = after(loaded, strike, strike, result('strikeout'))
    expect(bases(dropped)).deep.equals([6, 5, 4])
    expect(dropped.homeQueue).deep.equals([3])
    const scored = after(dropped, move(3, 'home'))
    expect(runs(scored)).equals(1)
    expect(scored.liveData.plays.currentPlay!.result.rbi).equals(0)
  })

  it('turns a 6-4-3 with the lead runner forced at second before the batter', function () {
    let state = after(
      walk(game()),
      { type: 'ballInPlay', contact: 'swing', fielder: F.SS },
      result('field_out', { outBy: 'throw' })
    )
    state = after(state, out(1, '2B', [F.SS, F['2B']], 'Force Out'))
    expect(outs(state)).equals(1)
    expect(bases(state)).deep.equals([null, null, null])
    state = after(state, out(2, '1B', [F['2B'], F['1B']]), close)
    const play = state.liveData.plays.allPlays.at(-1)!
    expect(play.result.eventType).equals('grounded_into_double_play')
    expect(
      play.runners.map(runner => [
        runner.details.runner.id,
        runner.movement.outNumber,
        runner.movement.forceOut,
        runner.credits.map(credit => `${credit.credit} ${credit.player?.id}`)
      ])
    ).deep.equals([
      [1, 1, true, [`f_assist ${F.SS}`, `f_putout ${F['2B']}`]],
      [2, 2, true, [`f_assist ${F['2B']}`, `f_putout ${F['1B']}`]]
    ])
  })

  it('forces only a runner with every base behind him taken, while the batter runs', function () {
    const twoOn = after(
      walk(walk(game())),
      { type: 'ballInPlay', contact: 'swing', fielder: F['3B'] },
      result('field_out', { outBy: 'throw' })
    )
    const atThird = after(twoOn, out(1, '3B', [F['3B']], 'Force Out'))
    expect(
      atThird.liveData.plays.currentPlay!.runners[0].movement.forceOut
    ).equals(true)
    // Once the runner behind him is out, the lead runner must be tagged.
    expect(bases(twoOn)).deep.equals([2, 1, null])
    const afterForce = after(
      twoOn,
      out(2, '2B', [F['3B'], F['2B']], 'Force Out')
    )
    expect(
      afterForce.liveData.plays.currentPlay!.runners.at(-1)!.movement.forceOut
    ).equals(true)
    const tag = after(afterForce, out(1, '3B', [F['2B'], F['3B']]))
    expect(
      tag.liveData.plays.currentPlay!.runners.at(-1)!.movement.forceOut
    ).equals(false)
    const secondAndThird = after(
      walk(game()),
      move(1, '2B', { reason: 'Steal' }),
      { type: 'ballInPlay', contact: 'swing', fielder: F['3B'] },
      result('field_out', { outBy: 'throw' })
    )
    const tagged = after(secondAndThird, out(1, '3B', [F['3B']]))
    expect(
      tagged.liveData.plays.currentPlay!.runners.at(-1)!.movement.forceOut
    ).equals(false)
  })

  it('puts the batter out another way', function () {
    let state = after(game(), result('other_out'))
    state = after(state, out(1, 'batter', [F.C]), close)
    expect(outs(state)).equals(1)
    expect(state.liveData.plays.allPlays[0].result.eventType).equals(
      'other_out'
    )
  })

  it('charges an error to one of the fielders who handled the ball', function () {
    let state = after(
      walk(game()),
      { type: 'ballInPlay', contact: 'swing', fielder: F.SS },
      result('field_error')
    )
    expect(bases(state)).deep.equals([2, 1, null])
    expect(state.liveData.linescore.teams.away.hits).equals(0)
    expect(applyAction(state, move(2, '2B')).problems[0].message).equals(
      'Charge the error first'
    )
    expect(
      applyAction(state, {
        type: 'fieldingPlay',
        fielders: [F.SS],
        error: F['2B']
      }).problems[0].message
    ).equals('The fielder charged must have handled the ball')
    expect(
      applyAction(state, { type: 'fieldingPlay', fielders: [3], error: 3 })
        .problems[0].message
    ).equals('That player is not in the field')
    state = after(state, {
      type: 'fieldingPlay',
      fielders: [F.SS, F['1B']],
      error: F['1B'],
      errorKind: 'throwing',
      locations: [{ x: 1, z: -30 }]
    })
    expect(state.liveData.linescore.teams.home.errors).equals(1)
    const credit =
      state.liveData.plays.currentPlay!.source.teamstation.errorCredit!
    expect(credit.player?.id).equals(F['1B'])
    expect(credit.defensiveRoute.map(hop => hop.location)).deep.equals([
      { x: 1, z: -30 },
      { x: 0, z: 0 }
    ])
    expect(
      applyAction(state, {
        type: 'fieldingPlay',
        fielders: [F.SS],
        error: F.SS
      }).problems[0].message
    ).equals('No error is waiting to be charged')
  })
})

describe('runners between pitches', function () {
  for (const outBeforeBallTwo of [false, true])
    it(`exports the out count at the delayed wild pitch with a putout ${outBeforeBallTwo ? 'before' : 'after'} ball two`, function () {
      const selected = after(walk(walk(game())), ball)
      const caught = out(1, '3B', [F.C, F['3B']], 'Caught Stealing')
      const state = after(
        selected,
        ...(outBeforeBallTwo ? [caught, ball] : [ball, caught]),
        move(2, '2B', {
          reason: 'Wild Pitch',
          pitchReference: selected.recentPitch!
        })
      )
      const document = currentDocumentOf(
        state,
        state.liveData.plays.currentPlay,
        { setupBefore: setupOf(selected), actions: [] }
      )
      const events = document.playEvents as Array<{
        details: { eventType?: string }
        count: { balls: number; strikes: number; outs: number }
      }>
      const index = events.findIndex(
        event => event.details.eventType === 'wild_pitch'
      )
      expect(events[index].count).deep.equals({
        balls: 1,
        strikes: 0,
        outs: Number(outBeforeBallTwo)
      })
      expect(events[index + 1].count).deep.equals({
        balls: 2,
        strikes: 0,
        outs: Number(outBeforeBallTwo)
      })
    })

  it('steals, and records a runner action on the play', function () {
    let state = after(single(game()), close)
    state = after(state, { type: 'baseRunning', kind: 'steal', runner: 1 })
    expect(bases(state)).deep.equals([null, 1, null])
    const current = state.liveData.plays.currentPlay!
    expect(current.playEvents.at(-1)!).deep.include({ type: 'action' })
    expect(current.runners.at(-1)!.details.movementReason).equals('Steal')
  })

  it('scores a runner who steals home, and is safe from a pickoff attempt', function () {
    let state = after(single(game()), close)
    state = after(state, {
      type: 'baseRunning',
      kind: 'pickoff_safe',
      runner: 1
    })
    expect(
      state.liveData.plays.currentPlay!.runners.at(-1)!.details.movementReason
    ).equals('Safe from Pickoff')
    state = after(state, {
      type: 'baseRunning',
      kind: 'defensive_indifference',
      runner: 1,
      to: 'home'
    })
    expect(runs(state)).equals(1)
  })

  it('picks a runner off for the third out and names the base', function () {
    let state = twoOuts(single(game()))
    state = after(state, {
      type: 'baseRunning',
      kind: 'pickoff',
      runner: 1,
      fielders: [F.P, F['1B']]
    })
    expect(state.liveData.plays.allPlays.at(-1)!.result.eventType).equals(
      'pickoff_1b'
    )
    expect(state.liveData.linescore.isTopInning).equals(false)
  })

  it('calls an out made another way between pitches an other out', function () {
    let state = twoOuts(single(game()))
    state = after(state, out(1, '1B', [F.P, F['1B']], 'Out on Appeal'))
    expect(state.liveData.plays.allPlays.at(-1)!.result.eventType).equals(
      'other_out'
    )
  })

  it('refuses a runner going backwards, passing another, or a runner not on base', function () {
    const state = after(walk(walk(game())), ball)
    expect(applyAction(state, move(1, '1B')).problems[0].message).equals(
      'A runner cannot go back'
    )
    expect(applyAction(state, move(2, '3B')).problems[0].message).equals(
      'Move the lead runner first; runners cannot pass each other.'
    )
    expect(applyAction(state, move(2, '2B')).problems[0].message).equals(
      'That base is occupied. Move the lead runner first.'
    )
    expect(applyAction(state, move(9, '2B')).problems[0].code).equals(
      'unknownPlayer'
    )
    expect(applyAction(state, move(3, '1B')).problems[0].message).equals(
      'The batter is not running'
    )
    expect(
      applyAction(state, { type: 'baseRunning', kind: 'steal', runner: 9 })
        .problems[0].code
    ).equals('unknownPlayer')
  })

  it('refuses a steal, or any advance, to the base the runner is on (QA 32)', function () {
    const state = after(walk(walk(game())), ball)
    const refused = (action: ScoringAction): string | undefined =>
      applyAction(state, action).problems[0]?.message
    for (const kind of [
      'steal',
      'caught_stealing',
      'defensive_indifference'
    ] as const)
      expect(
        refused({ type: 'baseRunning', kind, runner: 1, to: '2B' }),
        kind
      ).equals('That runner is already on 2B')
    for (const reason of ['Advance', 'Steal', 'Wild Pitch', 'Other'] as const)
      expect(refused(move(2, '1B', { reason })), reason).equals(
        'That runner is already on 1B'
      )
    expect(
      refused({
        type: 'batteryEvent',
        kind: 'wild_pitch',
        advances: [{ runner: 1, to: '2B' }]
      })
    ).equals('That runner is already on 2B')
    // Staying put is being safe on a pickoff, said or not.
    for (const action of [
      move(1, '2B'),
      move(1, '2B', { reason: 'Safe from Pickoff' }),
      { type: 'baseRunning', kind: 'pickoff_safe', runner: 1 } as const
    ])
      expect(refused(action), JSON.stringify(action)).equals(undefined)
  })

  it('advances runners on a wild pitch charged to the last pitch', function () {
    let state = after(single(game()), close, ball)
    state = after(state, {
      type: 'batteryEvent',
      kind: 'wild_pitch',
      advances: [{ runner: 1, to: '2B' }]
    })
    const action =
      state.liveData.plays.currentPlay!.source.teamstation.runnerActions!.at(
        -1
      )!
    expect(action.reason).equals('Wild Pitch')
    expect(action.pitchReference).deep.equals({ atBatIndex: 1, index: 0 })
    expect(
      state.liveData.plays.currentPlay!.playEvents.at(-1)!.details.code
    ).equals('wild_pitch')
    const passed = after(state, strike, {
      type: 'batteryEvent',
      kind: 'passed_ball',
      advances: [{ runner: 1, to: '3B' }]
    })
    expect(bases(passed)).deep.equals([null, null, 1])
    expect(
      applyAction(after(state, { type: 'pitch', call: 'F' }), {
        type: 'batteryEvent',
        kind: 'passed_ball'
      }).problems[0].message
    ).equals('Record an eligible pitch first')
    expect(
      applyAction(after(state, ball), {
        type: 'batteryEvent',
        kind: 'passed_ball'
      }).problems[0].message
    ).equals('Say where each runner went')
  })

  for (const [kind, reason] of [
    ['wild_pitch', 'Wild Pitch'],
    ['passed_ball', 'Passed Ball']
  ] as const)
    it(`joins a ${kind} batch to the event already used by a dragged runner`, () => {
      const before = after(walk(walk(walk(game()))), ball)
      const actions: ScoringAction[] = [
        move(1, 'home', { reason }),
        {
          type: 'batteryEvent',
          kind,
          advances: [
            { runner: 3, to: '2B' },
            { runner: 2, to: '3B' }
          ]
        }
      ]
      const state = after(before, ...actions)
      const current = state.liveData.plays.currentPlay!
      expect(current.playEvents.map(event => event.details.code)).deep.equals([
        'B',
        kind
      ])
      expect(
        current.runners.map(runner => runner.details.playIndex)
      ).deep.equals([1, 1, 1])
      expect(bases(state)).deep.equals([null, 3, 2])
      expect(runs(state)).equals(1)
      const saved = currentDocumentOf(state, current, {
        setupBefore: setupOf(before),
        actions
      }) as unknown as {
        runners: Array<{ details: { playIndex: number } }>
        playEvents: Array<{ details: { description: string } }>
      }
      expect(saved.runners.map(runner => runner.details.playIndex)).deep.equals(
        [1, 1, 1]
      )
      for (const id of [1, 2, 3])
        expect(saved.playEvents[1].details.description).includes(
          state.gameData.players[id].fullName
        )
      const next = after(state, ball).liveData.plays.currentPlay!
      expect(
        next.runners.every(runner => runner.details.playIndex === 1)
      ).equals(true)
      expect(next.playEvents[2].isPitch).equals(true)
    })

  it('moves every runner up a base on a balk without ending the appearance', function () {
    let state = after(walk(walk(walk(game()))), ball)
    expect(bases(state)).deep.equals([3, 2, 1])
    // The balk scores the runner from third and keeps the count.
    state = after(state, { type: 'batteryEvent', kind: 'balk' })
    expect(bases(state)).deep.equals([null, 3, 2])
    expect(runs(state)).equals(1)
    expect(state.pending).equals(null)
    expect(state.liveData.linescore.balls).equals(1)
    const current = state.liveData.plays.currentPlay!
    expect(current.result.rbi).equals(0)
    expect(current.runners.at(-1)!.details.movementReason).equals('Balk')
    expect(
      applyAction(after(game()), { type: 'batteryEvent', kind: 'balk' })
        .problems[0].message
    ).equals('No runners on base')
  })

  it('places a tiebreaker runner', function () {
    const state = after(game(), {
      type: 'gameFlow',
      kind: 'placeRunner',
      runner: 9,
      base: '2B'
    })
    expect(bases(state)).deep.equals([null, 9, null])
    expect(
      state.liveData.plays.currentPlay!.runners[0].details.movementReason
    ).equals('Place a Runner (Tiebreaker)')
    const bad: ScoringAction[] = [
      { type: 'gameFlow', kind: 'placeRunner', runner: 9, base: '2B' },
      { type: 'gameFlow', kind: 'placeRunner', runner: 1, base: '1B' },
      { type: 'gameFlow', kind: 'placeRunner', runner: 12, base: '1B' },
      { type: 'gameFlow', kind: 'placeRunner', runner: 9 }
    ]
    for (const action of bad)
      expect(applyAction(state, action).problems[0].code).equals('illegal')
  })
})

describe('closing and ending', function () {
  it('ends a half by hand and refuses to close an undecided play', function () {
    const state = after(game(), endHalf)
    expect(state.liveData.linescore.isTopInning).equals(false)
    expect(state.liveData.plays.allPlays).length(0)
    expect(
      applyAction(after(game(), result('field_out')), close).problems[0].message
    ).equals('The play is not decided yet')
    expect(
      applyAction(after(game(), result('field_out')), endHalf).problems[0]
        .message
    ).equals('Finish the current play first')
    expect(
      applyAction(
        after(game(), { type: 'ballInPlay', contact: 'swing', fielder: F.CF }),
        endHalf
      ).problems[0].message
    ).equals('A ball in play needs its result')
  })

  function dueAgain(state: GameState, batter: number): void {
    const back = strikeout(strikeout(strikeout(state)))
    expect(back.liveData.linescore.isTopInning).equals(true)
    expect(back.liveData.plays.currentPlay!.matchup.batter.id).equals(batter)
  }

  it('saves a steal when the half is ended by hand and brings the same batter back', function () {
    let state = walk(walk(game()))
    const batter = state.liveData.plays.currentPlay!.matchup.batter.id
    const index = state.liveData.boxscore.teams.away.battingIndex
    state = after(state, strike, {
      type: 'baseRunning',
      kind: 'steal',
      runner: 1,
      to: '3B'
    })
    // The walk left runners on first and second; the steal leaves first and third.
    expect(bases(state)).deep.equals([2, null, 1])
    expect(runs(state)).equals(0)
    state = after(
      state,
      { type: 'baseRunning', kind: 'steal', runner: 1, to: 'home' },
      endHalf
    )
    expect(runs(state)).equals(1)
    expect(state.liveData.linescore.isTopInning).equals(false)
    expect(state.liveData.boxscore.teams.away.battingIndex).equals(index)
    const saved = state.liveData.plays.allPlays.at(-1)!
    expect(saved.about.isComplete).equals(true)
    expect(saved.matchup.batter.id).equals(batter)
    expect(saved.result).includes({
      eventType: 'stolen_base_home',
      awayScore: 1,
      homeScore: 0
    })
    expect(
      saved.runners.map(runner => [
        runner.details.runner.id,
        runner.movement.start,
        runner.movement.end,
        runner.movement.runScored,
        runner.details.movementReason
      ])
    ).deep.equals([
      [1, 2, 3, false, 'Steal'],
      [1, 3, 4, true, 'Steal']
    ])
    expect(saved.playEvents.filter(event => event.isPitch)).length(1)
    dueAgain(state, batter)
  })

  it('saves the pitches when the half ends before the batter is out or hits', function () {
    const state = after(game(), strike, ball, endHalf)
    expect(state.liveData.boxscore.teams.away.battingIndex).equals(0)
    const saved = state.liveData.plays.allPlays.at(-1)!
    expect(saved.matchup.batter.id).equals(1)
    expect(saved.result).includes({
      event: 'At Bat Ended',
      eventType: 'ts_at_bat_ended'
    })
    expect(eventTypeName(saved.result.eventType)).equals(
      'At-bat ended with the half'
    )
    expect(saved.runners).length(0)
    expect(saved.playEvents.filter(event => event.isPitch).length).equals(2)
    dueAgain(state, 1)
  })

  it('names a half ended by hand after the running play it was taken on', function () {
    const cases: Array<[ScoringAction, string]> = [
      [
        {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [{ runner: 1, to: '2B' }]
        },
        'wild_pitch'
      ],
      [
        {
          type: 'batteryEvent',
          kind: 'passed_ball',
          advances: [{ runner: 1, to: '2B' }]
        },
        'passed_ball'
      ],
      [
        {
          type: 'batteryEvent',
          kind: 'balk',
          advances: [{ runner: 1, to: '2B' }]
        },
        'balk'
      ],
      [
        { type: 'baseRunning', kind: 'defensive_indifference', runner: 1 },
        'defensive_indiff'
      ],
      [
        {
          type: 'runnerMovement',
          runner: 1,
          to: '2B',
          reason: 'Throwing Error'
        },
        'error'
      ],
      [
        { type: 'baseRunning', kind: 'pickoff_safe', runner: 1 },
        'ts_at_bat_ended'
      ]
    ]
    for (const [action, eventType] of cases) {
      const state = after(walk(game()), ball, action, endHalf)
      const saved = state.liveData.plays.allPlays.at(-1)!
      expect(saved.result.eventType, JSON.stringify(action)).equals(eventType)
      expect(saved.matchup.batter.id).equals(2)
      expect(state.liveData.boxscore.teams.away.battingIndex).equals(1)
    }
  })

  it('names the run that scored, not the last runner to move', function () {
    let state = walk(walk(game()))
    state = after(
      state,
      { type: 'baseRunning', kind: 'steal', runner: 1, to: '3B' },
      { type: 'baseRunning', kind: 'steal', runner: 1, to: 'home' },
      { type: 'baseRunning', kind: 'steal', runner: 2, to: '3B' },
      endHalf
    )
    const saved = state.liveData.plays.allPlays.at(-1)!
    expect(runs(state)).equals(1)
    expect(saved.result.eventType).equals('stolen_base_home')
    expect(saved.result.event).equals('Steal')
  })

  it('names a steal, not the pickoff throw the runner then beat', function () {
    const state = after(
      walk(game()),
      { type: 'baseRunning', kind: 'steal', runner: 1, to: '2B' },
      { type: 'baseRunning', kind: 'pickoff_safe', runner: 1 },
      endHalf
    )
    const saved = state.liveData.plays.allPlays.at(-1)!
    expect(saved.result).includes({
      event: 'Steal',
      eventType: 'stolen_base_2b'
    })
  })

  it('names no running play for a placed tiebreaker runner and pitches', function () {
    const state = after(
      game(),
      { type: 'gameFlow', kind: 'placeRunner', runner: 9, base: '2B' },
      ball,
      endHalf
    )
    const saved = state.liveData.plays.allPlays.at(-1)!
    expect(saved.result.eventType).equals('ts_at_bat_ended')
    expect(saved.runners).length(1)
  })

  it('saves no play when the half ends with only the tiebreaker runner placed', function () {
    const state = after(
      game(),
      { type: 'gameFlow', kind: 'placeRunner', runner: 9, base: '2B' },
      endHalf
    )
    expect(state.liveData.linescore.isTopInning).equals(false)
    expect(state.liveData.plays.allPlays).length(0)
    expect(state.liveData.boxscore.teams.away.battingIndex).equals(0)
  })

  it('drops the at-bat on an older end of the half, as it was scored', function () {
    const olderEndHalf: ScoringAction = { type: 'gameFlow', kind: 'endHalf' }
    const state = after(game(), strike, ball, olderEndHalf)
    expect(state.liveData.linescore.isTopInning).equals(false)
    expect(state.liveData.plays.allPlays).length(0)
  })

  it('moves on after a strikeout when the half is then ended', function () {
    let state = strikeout(game())
    expect(state.liveData.plays.currentPlay!.matchup.batter.id).equals(2)
    state = after(state, endHalf)
    expect(state.liveData.plays.allPlays.at(-1)!.result.eventType).equals(
      'strikeout'
    )
    expect(state.liveData.plays.allPlays).length(1)
    dueAgain(state, 2)
  })

  it('records a caught stealing that ends the half and brings the same batter back', function () {
    let state = twoOuts(walk(game()))
    const batter = state.liveData.plays.currentPlay!.matchup.batter.id
    const index = state.liveData.boxscore.teams.away.battingIndex
    state = after(state, strike, {
      type: 'baseRunning',
      kind: 'caught_stealing',
      runner: 1,
      to: '2B',
      fielders: [F.C, F.SS]
    })
    expect(state.liveData.linescore.isTopInning).equals(false)
    expect(state.liveData.boxscore.teams.away.battingIndex).equals(index)
    const saved = state.liveData.plays.allPlays.at(-1)!
    expect(saved.matchup.batter.id).equals(batter)
    expect(saved.result.eventType).equals('caught_stealing_2b')
    expect(saved.playEvents.filter(event => event.isPitch)).length(1)
    const putout = saved.runners.find(runner => runner.movement.isOut)!
    expect(putout.details.movementReason).equals('Caught Stealing')
    expect(putout.credits.map(credit => credit.credit)).deep.equals([
      'f_assist',
      'f_putout'
    ])
    expect(putout.credits.map(credit => credit.player?.id)).deep.equals([
      F.C,
      F.SS
    ])
    dueAgain(state, batter)
  })

  it('keeps every putout when a pickoff makes the third out', function () {
    let state = strikeout(walk(walk(game())))
    const batter = state.liveData.plays.currentPlay!.matchup.batter.id
    state = after(
      state,
      {
        type: 'baseRunning',
        kind: 'caught_stealing',
        runner: 1,
        to: '3B',
        fielders: [F.C, F['3B']]
      },
      {
        type: 'baseRunning',
        kind: 'pickoff',
        runner: 2,
        fielders: [F.P, F['1B']]
      }
    )
    expect(outs(state)).equals(0)
    expect(state.liveData.linescore.isTopInning).equals(false)
    const saved = state.liveData.plays.allPlays.at(-1)!
    expect(saved.matchup.batter.id).equals(batter)
    expect(saved.result.eventType).equals('pickoff_1b')
    const outsOnThePlay = saved.runners.filter(runner => runner.movement.isOut)
    expect(
      outsOnThePlay.map(runner => [
        runner.details.runner.id,
        runner.details.movementReason,
        runner.credits.map(credit => credit.credit).join(','),
        runner.credits.map(credit => credit.player?.id).join(',')
      ])
    ).deep.equals([
      [1, 'Caught Stealing', 'f_assist,f_putout', `${F.C},${F['3B']}`],
      [2, 'Picked Off', 'f_assist,f_putout', `${F.P},${F['1B']}`]
    ])
    dueAgain(state, batter)
  })

  it('ends the game between at-bats and then takes nothing more', function () {
    const ended = play(game(), { type: 'gameFlow', kind: 'endGame' })
    expect(ended.state.final).equals(true)
    expect(ended.transitions).deep.equals([{ type: 'gameEnded' }])
    expect(applyAction(ended.state, ball).problems[0].code).equals('gameOver')
    expect(
      applyAction(ended.state, { type: 'gameFlow', kind: 'endGame' })
        .problems[0].code
    ).equals('gameOver')
  })

  it('keeps lineup changes without adding a play on End Game', function () {
    const switched = after(strikeout(game()), {
      type: 'lineup',
      kind: 'batterSide',
      batSide: 'L'
    })
    const added = after(strikeout(game()), {
      type: 'lineup',
      kind: 'addPlayer',
      player: 19,
      side: 'away',
      name: 'Late Arrival'
    })
    for (const state of [switched, added]) {
      const final = after(state, { type: 'gameFlow', kind: 'endGame' })
      expect(final.final).equals(true)
      expect(final.liveData.plays.allPlays).deep.equals(
        state.liveData.plays.allPlays
      )
    }
  })

  it('closes a decided play before ending the game', function () {
    const state = after(single(game()), { type: 'gameFlow', kind: 'endGame' })
    expect(state.final).equals(true)
    expect(state.liveData.plays.allPlays).length(1)
  })

  it('moves a runner after the play is decided and before it closes', function () {
    let state = single(game())
    expect(applyAction(state, move(1, '1B')).problems[0].message).equals(
      'The runner is already there'
    )
    state = after(state, move(1, '2B'))
    expect(bases(state)).deep.equals([null, 1, null])
    expect(
      state.liveData.plays.currentPlay!.runners.at(-1)!.details.movementReason
    ).equals('Advance')
    state = after(state, out(1, '3B', [F.LF, F['3B']]))
    expect(outs(state)).equals(1)
  })
})
