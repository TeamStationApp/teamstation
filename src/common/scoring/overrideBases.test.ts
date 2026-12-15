import { expect } from 'chai'
import { describe, it } from 'mocha'

import { memoryStore } from '../../app/scoring/scoringSource'
import {
  after,
  ball,
  bases,
  close,
  F,
  game,
  outs,
  strike,
  strikeout,
  TEAMS,
  walk
} from '../../test/scoringGames'
import { dictatedAction, type ScoringAction } from './actions'
import { applyAction } from './apply'
import { BASEBALL_GAME_RULES } from './gameRules'
import { ScoringSession } from './session'
import { type GameState, setupOf } from './state'

/**
 * An override that leaves out the bases. Dictation marks one (`keepBases`),
 * and it keeps the runners in the same half; an unmarked one was saved before
 * the mark, and clears them as it did then.
 */

/** The override as dictation sends it: through `dictatedAction`. */
function said(fields: Record<string, unknown>): ScoringAction {
  const result = dictatedAction('gameFlow', { kind: 'override', ...fields })
  if ('problem' in result) throw new Error(result.problem.message)
  return result.action
}
const unmarked: ScoringAction = { type: 'gameFlow', kind: 'override', outs: 2 }

const relief: ScoringAction = {
  type: 'lineup',
  kind: 'position',
  side: 'home',
  position: 'P',
  player: F.SS
}

/** One out, batter 4 up, 3 on first and 2 on second. */
const twoOn = (): GameState => walk(walk(strikeout(game())))

describe('an override that leaves out the bases', function () {
  it('keeps both runners when the scorer corrects one out to two', function () {
    const before = twoOn()
    expect(bases(before)).deep.equals([3, 2, null])
    expect(outs(before)).equals(1)
    const state = after(before, said({ outs: 2 }))
    expect(outs(state)).equals(2)
    expect(bases(state)).deep.equals([3, 2, null])
    expect(state.liveData.linescore.offense.batter?.id).equals(4)
  })

  it('says the lineup must change first when the batter due is on base and it names no batter', function () {
    // The new order has the runner on third bat next.
    let before = walk(walk(walk(game())))
    before = strikeout(
      after(before, {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [4, 1, 2, 3, 5, 6, 7, 8, 9]
      })
    )
    expect(before.awaitingBatter?.duePlayerId).equals(1)
    // Refused before too, new or replayed: only the words are the lineup's.
    for (const action of [said({ outs: 2 }), unmarked])
      for (const replay of [false, true]) {
        const refused = applyAction(before, action, { replay })
        expect(refused.problems).deep.equals([
          {
            code: 'illegal',
            message: 'The batter due is on base: change the lineup first'
          }
        ])
        expect(refused.state).equals(before)
      }
    // One that names a batter is judged on him, as it was.
    const named: ScoringAction = {
      type: 'gameFlow',
      kind: 'override',
      outs: 2,
      batter: 5,
      keepBases: true
    }
    const state = after(before, named)
    expect(outs(state)).equals(2)
    expect(bases(state)).deep.equals([3, 2, 1])
    expect(
      applyAction(before, { ...named, batter: F.SS }).problems[0].message
    ).equals('Choose a batter from the batting team lineup.')
  })

  it('keeps each runner’s pitcher and his reaching on an error', function () {
    // The placed runner counts as on by an error, charged to the starter;
    // the reliever walks the next batter.
    const before = walk(
      after(
        strikeout(game()),
        { type: 'gameFlow', kind: 'placeRunner', runner: 9, base: '2B' },
        relief
      )
    )
    const charges = (state: GameState): unknown => {
      const { responsiblePitcher, reachedOnError } =
        state.liveData.linescore.offense
      return {
        first: [responsiblePitcher?.first?.id, reachedOnError?.first],
        second: [responsiblePitcher?.second?.id, reachedOnError?.second]
      }
    }
    expect(bases(before)).deep.equals([2, 9, null])
    expect(charges(before)).deep.equals({
      first: [F.SS, false],
      second: [F.P, true]
    })
    const state = after(before, said({ outs: 2 }))
    expect(bases(state)).deep.equals([2, 9, null])
    expect(charges(state)).deep.equals(charges(before))
  })

  it('empties the bases when the half changes', function () {
    const state = after(twoOn(), said({ top: false, batter: 10, pitcher: 1 }))
    expect(state.liveData.linescore.isTopInning).equals(false)
    expect(bases(state)).deep.equals([null, null, null])
  })

  it('empties the bases when only the inning changes', function () {
    const state = after(twoOn(), said({ inning: 2, batter: 4 }))
    expect(state.liveData.linescore.currentInning).equals(2)
    expect(state.liveData.linescore.isTopInning).equals(true)
    expect(bases(state)).deep.equals([null, null, null])
  })

  it('keeps the runners when the inning and half sent are the present ones', function () {
    const state = after(twoOn(), said({ inning: 1, top: true, outs: 2 }))
    expect(outs(state)).equals(2)
    expect(bases(state)).deep.equals([3, 2, null])
  })

  it('leaves empty bases empty', function () {
    const state = after(strikeout(game()), said({ outs: 2 }))
    expect(outs(state)).equals(2)
    expect(bases(state)).deep.equals([null, null, null])
  })

  it('refuses a batter who is a kept runner, and changes nothing', function () {
    const before = twoOn()
    const kept = JSON.stringify(before)
    const refused = applyAction(before, said({ outs: 2, batter: 3 }))
    expect(refused.problems.map(problem => problem.message)).deep.equals([
      'Bases need distinct batting-team players, and cannot include the batter.'
    ])
    expect(JSON.stringify(refused.state)).equals(kept)
  })
})

describe('an override that lists the bases', function () {
  it('clears them with an empty list or three empty bases', function () {
    for (const list of [[], [null, null, null]])
      expect(
        bases(after(twoOn(), said({ bases: list }))),
        JSON.stringify(list)
      ).deep.equals([null, null, null])
  })

  it('sets who is on', function () {
    expect(bases(after(twoOn(), said({ bases: [null, 3, null] })))).deep.equals(
      [null, 3, null]
    )
  })
})

describe('an override saved before it could keep the runners', function () {
  const context = {
    gamePk: 'g1',
    teams: TEAMS,
    setup: setupOf(game()),
    rules: BASEBALL_GAME_RULES
  }
  const open = async (
    store: ReturnType<typeof memoryStore>
  ): Promise<ScoringSession> =>
    await ScoringSession.open(store, 'g1', context, {
      setTimer: () => null,
      clearTimer: () => undefined
    })
  const twoOnActions = [
    ...[strike, strike, strike, close],
    ...[ball, ball, ball, ball, close],
    ...[ball, ball, ball, ball, close]
  ]
  const scored = async (
    store: ReturnType<typeof memoryStore>,
    override: ScoringAction
  ): Promise<ScoringSession> => {
    const session = await open(store)
    for (const action of [...twoOnActions, override, ball])
      expect(session.apply(action).problems).deep.equals([])
    await session.flush()
    return session
  }

  it('clears the bases, applied new or replayed', function () {
    for (const replay of [false, true]) {
      const applied = applyAction(twoOn(), unmarked, { replay })
      expect(applied.problems).deep.equals([])
      expect(outs(applied.state)).equals(2)
      expect(bases(applied.state)).deep.equals([null, null, null])
    }
  })

  it('opens from its stored records with the same bases and plays', async function () {
    const store = memoryStore()
    const session = await scored(store, unmarked)
    const stored = JSON.stringify(store.games.get('g1'))
    expect(stored).includes('"kind":"override"')
    expect(stored).not.includes('keepBases')
    const reopened = await open(store)
    expect(outs(reopened.state)).equals(2)
    expect(bases(reopened.state)).deep.equals([null, null, null])
    expect(reopened.state.liveData.plays.allPlays).deep.equals(
      session.state.liveData.plays.allPlays
    )
    expect(JSON.stringify(store.games.get('g1'))).equals(stored)
  })

  it('stays apart from a new one, which saves, reopens and undoes with the runners on', async function () {
    const store = memoryStore()
    await scored(store, said({ outs: 2 }))
    const reopened = await open(store)
    expect(outs(reopened.state)).equals(2)
    expect(bases(reopened.state)).deep.equals([3, 2, null])
    // The pitch, then the correction itself.
    expect(reopened.undo().problems).deep.equals([])
    expect(outs(reopened.state)).equals(2)
    expect(bases(reopened.state)).deep.equals([3, 2, null])
    expect(reopened.undo().problems).deep.equals([])
    expect(outs(reopened.state)).equals(1)
    expect(bases(reopened.state)).deep.equals([3, 2, null])
  })
})
