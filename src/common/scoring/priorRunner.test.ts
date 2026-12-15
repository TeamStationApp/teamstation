import { expect } from 'chai'
import { describe, it } from 'mocha'

import { priorRunnerFixture } from '../../test/priorRunnerFixture'
import { HttpError } from '../errors'
import { tagTargets } from '../eventTags'
import type { ScoringAction } from './actions'
import { applyActions } from './apply'
import { BASEBALL_GAME_RULES } from './gameRules'
import { storedRecordOf } from './gumbo'
import { baseIds } from './lineup'
import { forPlayback } from './playbackTimes'
import { priorRunners, returnPriorRunner } from './priorRunner'
import { overrideOf, previousRunnerError } from './rules'
import { ScoringSession } from './session'
import { copyState, setupOf } from './state'

function correct(
  s: ScoringSession,
  to: number
): NonNullable<ReturnType<typeof returnPriorRunner>> {
  const result = returnPriorRunner(s.opening, s.actions, s.state, 100, to)
  expect(result).not.equals(null)
  expect(s.sync(result!.log, result!.retainedEvents)).deep.equals([])
  return result!
}
describe('prior runner corrections', () => {
  it('keeps the corrected runner through a later override that keeps the runners, and not through one that clears them', () => {
    for (const keepBases of [true, undefined]) {
      const { session: s } = priorRunnerFixture('first')
      expect(baseIds(s.state)).deep.equals([null, 100, null])
      const override: ScoringAction = {
        type: 'gameFlow',
        kind: 'override',
        outs: 1,
        ...(keepBases == null ? {} : { keepBases })
      }
      expect(s.apply(override).problems).deep.equals([])
      if (keepBases === true) {
        const { log } = correct(s, 1)
        expect(log).deep.include(override)
        expect(baseIds(s.state)).deep.equals([100, null, null])
        expect(s.state.liveData.linescore.outs).equals(1)
      } else {
        expect(baseIds(s.state)).deep.equals([null, null, null])
        expect(returnPriorRunner(s.opening, s.actions, s.state, 100, 1)).equals(
          null
        )
      }
    }
  })
  const throwingError = {
    type: 'runnerMovement',
    reason: 'Throwing Error',
    error: 207
  } as const
  for (const laterHalf of [false, true])
    it(`preserves the selected throwing error when correcting ${laterHalf ? 'a later half' : 'the same at-bat'}`, async () => {
      const { session: s, store } = priorRunnerFixture('timed')
      const firstError = { ...throwingError, errorEvent: 4, earlierError: true }
      const flyOut: ScoringAction[] = [
        { type: 'ballInPlay', contact: 'swing', fielder: 207 },
        { type: 'result', eventType: 'field_out', outBy: 'catch' },
        { type: 'gameFlow', kind: 'closePlay' }
      ]
      const actions: ScoringAction[] = [
        { type: 'gameFlow', kind: 'placeRunner', runner: 104, base: '1B' },
        { type: 'gameFlow', kind: 'placeRunner', runner: 105, base: '2B' },
        { type: 'gameFlow', kind: 'placeRunner', runner: 106, base: '3B' },
        { type: 'pitch', call: 'B' },
        { ...throwingError, runner: 106, to: 'home' },
        { ...throwingError, runner: 105, to: '3B' },
        { ...firstError, runner: 104, to: '2B' }
      ]
      if (laterHalf)
        actions.push(
          ...flyOut,
          ...flyOut,
          ...flyOut,
          { type: 'ballInPlay', contact: 'swing', fielder: 107 },
          { type: 'result', eventType: 'double' },
          { type: 'gameFlow', kind: 'closePlay' }
        )
      else
        actions.push(
          { ...firstError, runner: 105, to: 'home' },
          { type: 'runnerMovement', runner: 104, to: '3B' },
          ...flyOut
        )
      expect(s.sync(actions)).deep.equals([])
      await s.flush()
      const stored = JSON.stringify((await store.load(s.gameId)).plays[0])
      const errorIndexes = (
        session: ScoringSession
      ): Array<number | undefined> =>
        session.state.liveData.plays.allPlays[0].runners
          .filter(row => row.details.movementReason === 'Throwing Error')
          .map(row => row.details.playIndex)
      const expected = laterHalf ? [4, 5, 4] : [4, 5, 4, 4]
      expect(errorIndexes(s)).deep.equals(expected)
      const runner = laterHalf ? 200 : 104
      const to = laterHalf ? 1 : 2
      const corrected = returnPriorRunner(
        s.opening,
        s.actions,
        s.state,
        runner,
        to
      )!
      expect(corrected).not.equals(null)
      expect(s.sync(corrected.log, corrected.retainedEvents)).deep.equals([])
      expect(baseIds(s.state)[to - 1]).equals(runner)
      expect(errorIndexes(s)).deep.equals(expected)
      await s.flush()
      if (laterHalf)
        expect(JSON.stringify((await store.load(s.gameId)).plays[0])).equals(
          stored
        )
      const reopened = await ScoringSession.open(
        store,
        s.gameId,
        {
          gamePk: s.gameId,
          teams: s.opening.gameData.teams,
          setup: setupOf(s.opening),
          rules: BASEBALL_GAME_RULES
        },
        { setTimer: () => null, clearTimer: () => undefined }
      )
      expect(baseIds(reopened.state)[to - 1]).equals(runner)
      expect(errorIndexes(reopened)).deep.equals(expected)
    })
  it('keeps two error groups distinct when the correction removes one charge and shifts the other', () => {
    const { session: s } = priorRunnerFixture('timed')
    const earlierError = { ...throwingError, errorEvent: 3, earlierError: true }
    const placeAtThird = {
      type: 'gameFlow',
      kind: 'placeRunner',
      base: '3B'
    } as const
    expect(
      s.sync([
        { type: 'gameFlow', kind: 'placeRunner', runner: 104, base: '1B' },
        { ...placeAtThird, runner: 105 },
        { type: 'pitch', call: 'B' },
        { ...throwingError, runner: 104, to: '2B' },
        { ...throwingError, runner: 105, to: 'home' },
        { ...placeAtThird, runner: 106 },
        { ...throwingError, runner: 106, to: 'home', errorEvent: 4 },
        { ...placeAtThird, runner: 107 },
        { ...earlierError, runner: 107, to: 'home' },
        { ...placeAtThird, runner: 108 },
        { ...earlierError, runner: 108, to: 'home' },
        ...Array<ScoringAction>(3).fill({ type: 'pitch', call: 'C' }),
        { type: 'gameFlow', kind: 'closePlay' }
      ])
    ).deep.equals([])
    const corrected = returnPriorRunner(s.opening, s.actions, s.state, 104, 1)!
    expect(corrected).not.equals(null)
    expect(s.sync(corrected.log, corrected.retainedEvents)).deep.equals([])
    expect(baseIds(s.state)).deep.equals([104, null, null])
    expect(s.state.liveData.linescore.teams.home.errors).equals(2)
    expect(
      s.state.liveData.plays.allPlays[0].runners
        .filter(row => row.details.movementReason === 'Throwing Error')
        .map(row => [
          row.details.runner.id,
          row.details.playIndex,
          row.credits.length
        ])
    ).deep.equals([
      [105, 3, 1],
      [106, 3, 0],
      [107, 6, 1],
      [108, 6, 0]
    ])
  })
  for (const sharedError of [false, true])
    it(`does not require present-day setup completeness for retained old ${sharedError ? 'shared errors' : 'pitches'}`, async () => {
      const fixture = priorRunnerFixture('second')
      const opening = copyState(fixture.session.opening)
      opening.liveData.boxscore.teams.home.defense.SS = null
      const options = { setTimer: () => null, clearTimer: () => undefined }
      const initial = ScoringSession.start(
        fixture.store,
        fixture.session.gameId,
        opening,
        options
      )
      if (sharedError) {
        for (const action of [
          { type: 'gameFlow', kind: 'placeRunner', runner: 103, base: '3B' },
          { type: 'gameFlow', kind: 'placeRunner', runner: 104, base: '1B' },
          {
            type: 'runnerMovement',
            runner: 103,
            to: 'home',
            reason: 'Throwing Error',
            error: 207
          }
        ] as ScoringAction[])
          expect(initial.apply(action).problems).deep.equals([])
        expect(
          initial.apply({
            type: 'runnerMovement',
            runner: 104,
            to: '2B',
            reason: 'Throwing Error',
            error: 207,
            errorEvent: previousRunnerError(
              initial.state,
              'Throwing Error',
              207
            )
          }).problems
        ).deep.equals([])
      }
      for (const action of [
        { type: 'pitch', call: 'B' },
        {
          type: 'lineup',
          kind: 'roster',
          setup: setupOf(fixture.session.opening)
        },
        ...(sharedError
          ? [{ type: 'runnerMovement', runner: 104, to: 'home' }]
          : []),
        ...fixture.session.actions
      ] as ScoringAction[])
        expect(initial.apply(action).problems).deep.equals([])
      await initial.flush()
      const context = {
        gamePk: initial.gameId,
        teams: opening.gameData.teams,
        setup: setupOf(opening),
        rules: BASEBALL_GAME_RULES
      }
      const s = await ScoringSession.open(
        fixture.store,
        initial.gameId,
        context,
        {
          ...options,
          requireCurrentSetup: true
        }
      )
      expect(s.readOnly).equals(false)
      const previous = JSON.stringify(s.picture().plays.get(0))
      const corrected = returnPriorRunner(
        s.opening,
        s.actions,
        s.state,
        100,
        2
      )!
      expect(corrected).not.equals(null)
      for (const action of s.actions)
        if (action.type === 'runnerMovement' && action.errorEvent != null)
          expect(corrected.log.includes(action)).equals(true)
      expect(s.sync(corrected.log, corrected.retainedEvents, true)).deep.equals(
        []
      )
      expect(baseIds(s.state)).deep.equals([101, 100, null])
      expect(JSON.stringify(s.picture().plays.get(0))).equals(previous)
      await s.flush()
      const reopened = await ScoringSession.open(
        fixture.store,
        s.gameId,
        context,
        {
          ...options,
          requireCurrentSetup: true
        }
      )
      expect(baseIds(reopened.state)).deep.equals([101, 100, null])
      expect(JSON.stringify(reopened.picture().plays.get(0))).equals(previous)
    })
  for (const stale of [false, true])
    it(`preserves replay-only suffix actions and rejects invalid corrections atomically${stale ? ' through stale save retries' : ''}`, async () => {
      const { session: initial, store } = priorRunnerFixture('second')
      initial.apply({ type: 'pitch', call: 'B' })
      const setup = setupOf(initial.state)
      setup.sides.home.battingOrder[8] = 200
      await initial.flush()
      const saved = store.games.get(initial.gameId)!.currentPlay as unknown as {
        teamStation: { actions: ScoringAction[] }
      }
      saved.teamStation.actions.push(
        { type: 'lineup', kind: 'roster', setup },
        { type: 'pitch', call: 'C' }
      )
      const context = {
        gamePk: initial.gameId,
        teams: initial.opening.gameData.teams,
        setup: setupOf(initial.opening),
        rules: BASEBALL_GAME_RULES
      }
      const options = { setTimer: () => null, clearTimer: () => undefined }
      const s = await ScoringSession.open(
        store,
        initial.gameId,
        context,
        options
      )
      expect(s.readOnly).equals(false)
      // The injected legacy events have no stored tag IDs yet. Compare all
      // scoring data; reopening may assign those previously absent identities.
      const currentOf = (session: ScoringSession): string =>
        JSON.stringify({ ...session.picture().current, tagTargets: undefined })
      const current = currentOf(s)
      const corrected = returnPriorRunner(
        s.opening,
        s.actions,
        s.state,
        100,
        2
      )!
      expect(corrected).not.equals(null)
      const before = JSON.stringify({ state: s.state, actions: s.actions })
      let notifications = 0
      const unsubscribe = s.subscribe(() => notifications++)
      const invalid: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
      expect(
        s.sync([...corrected.log, invalid], corrected.retainedEvents, true)
      ).not.deep.equals([])
      expect(JSON.stringify({ state: s.state, actions: s.actions })).equals(
        before
      )
      expect(notifications).equals(0)
      // A clone of the legacy action is newly supplied, not retained history.
      const cloned = corrected.log.map(action =>
        action.type === 'lineup' ? { ...action } : action
      )
      expect(s.sync(cloned, corrected.retainedEvents, true)).not.deep.equals([])
      expect(JSON.stringify({ state: s.state, actions: s.actions })).equals(
        before
      )
      expect(s.sync(corrected.log, corrected.retainedEvents, true)).deep.equals(
        []
      )
      expect(baseIds(s.state)).deep.equals([101, 100, null])
      expect(currentOf(s)).equals(current)
      unsubscribe()
      if (stale) {
        const save = store.save.bind(store)
        let conflicts = 2
        store.save = async (...args) => {
          if (conflicts-- > 0)
            throw new HttpError('conflict', 'Lineups changed', { stale: true })
          return await save(...args)
        }
      }
      await s.flush()
      expect(s.rebases).equals(stale ? 2 : 0)
      expect(s.state.liveData.boxscore.teams.home.battingOrder).deep.equals(
        setup.sides.home.battingOrder
      )
      const reopened = await ScoringSession.open(
        store,
        s.gameId,
        context,
        options
      )
      expect(baseIds(reopened.state)).deep.equals([101, 100, null])
      expect(currentOf(reopened)).equals(current)
    })
  for (const pitched of [false, true])
    it(`retains legacy history when correcting a later single${pitched ? ' after current pitches' : ''}`, async () => {
      const { session: initial, store } = priorRunnerFixture('timed')
      expect(initial.sync([])).deep.equals([])
      const draft = overrideOf(initial.state)
      const actions: ScoringAction[] = [
        {
          type: 'gameFlow',
          kind: 'override',
          ...draft,
          batter: draft.batter ?? undefined,
          pitcher: draft.pitcher ?? undefined,
          outs: 2
        },
        { type: 'gameFlow', kind: 'placeRunner', runner: 101, base: '3B' },
        { type: 'ballInPlay', contact: 'swing', fielder: 207 },
        { type: 'result', eventType: 'field_out', outBy: 'catch' },
        { type: 'gameFlow', kind: 'closePlay' },
        { type: 'ballInPlay', contact: 'swing', fielder: 107 },
        { type: 'result', eventType: 'double' },
        { type: 'gameFlow', kind: 'closePlay' },
        { type: 'ballInPlay', contact: 'swing', fielder: 107 },
        { type: 'result', eventType: 'single' },
        { type: 'gameFlow', kind: 'closePlay' },
        ...(pitched
          ? ([
              { type: 'pitch', call: 'B' },
              { type: 'pitch', call: 'C' }
            ] as ScoringAction[])
          : [])
      ]
      for (const action of actions)
        expect(initial.apply(action).problems).deep.equals([])
      await initial.flush()
      // Older scoring versions saved this order. Reopening already supports
      // it; correcting a later play must not reinterpret the old decision.
      const first = store.games.get(initial.gameId)!.plays[0] as unknown as {
        teamStation: {
          actions: ScoringAction[]
          actionTimes?: string[]
          playbackTimes?: string[]
        }
      }
      const at =
        first.teamStation.actions.findIndex(a => a.type === 'result') + 1
      first.teamStation.actions.splice(at, 0, {
        type: 'runnerMovement',
        runner: 101,
        to: 'home'
      })
      for (const key of ['actionTimes', 'playbackTimes'] as const) {
        const times = first.teamStation[key]
        times?.splice(at, 0, times[at - 1])
      }
      const context = {
        gamePk: initial.gameId,
        teams: initial.opening.gameData.teams,
        setup: setupOf(initial.opening),
        rules: BASEBALL_GAME_RULES
      }
      const options = { setTimer: () => null, clearTimer: () => undefined }
      const s = await ScoringSession.open(
        store,
        initial.gameId,
        context,
        options
      )
      expect(s.readOnly).equals(false)
      expect(baseIds(s.state)).deep.equals([201, null, 200])
      expect(applyActions(s.opening, s.actions).problems).not.deep.equals([])
      const before = {
        first: JSON.stringify(s.picture().plays.get(0)),
        current: JSON.stringify(s.picture().current)
      }
      const corrected = returnPriorRunner(s.opening, s.actions, s.state, 200, 2)
      expect(corrected).not.equals(null)
      expect(s.sync(corrected!.log, corrected!.retainedEvents)).deep.equals([])
      expect(baseIds(s.state)).deep.equals([201, 200, null])
      expect(JSON.stringify(s.picture().plays.get(0))).equals(before.first)
      expect(JSON.stringify(s.picture().current)).equals(before.current)
      await s.flush()
      const reopened = await ScoringSession.open(
        store,
        s.gameId,
        context,
        options
      )
      expect(baseIds(reopened.state)).deep.equals([201, 200, null])
      expect(JSON.stringify(reopened.picture().plays.get(0))).equals(
        before.first
      )
      expect(JSON.stringify(reopened.picture().current)).equals(before.current)
    })
  for (const when of ['strike three', 'ball one', 'the preceding at-bat'])
    it(`keeps the missed pitch on ${when} after correcting an earlier steal`, async () => {
      const { session: s, store } = priorRunnerFixture('timed')
      const ballOne = when === 'ball one'
      const following = when === 'the preceding at-bat'
      const strike = { type: 'pitch', call: 'C' } as const
      const close = { type: 'gameFlow', kind: 'closePlay' } as const
      expect(
        s.sync([
          { type: 'gameFlow', kind: 'placeRunner', runner: 104, base: '1B' },
          { type: 'gameFlow', kind: 'placeRunner', runner: 105, base: '2B' },
          { type: 'gameFlow', kind: 'placeRunner', runner: 106, base: '3B' },
          ...(ballOne ? [] : [strike, strike]),
          {
            type: 'baseRunning',
            kind: 'caught_stealing',
            runner: 105,
            to: '3B',
            fielders: [202, 205]
          },
          { type: 'baseRunning', kind: 'steal', runner: 104 },
          { type: 'pitch', call: ballOne ? 'B' : 'S' }
        ])
      ).deep.equals([])
      const selected = s.state.recentPitch!
      if (ballOne) expect(s.apply(strike).problems).deep.equals([])
      if (following) expect(s.apply(close).problems).deep.equals([])
      const reason = ballOne ? 'Wild Pitch' : 'Passed Ball'
      expect(
        s.apply({
          type: 'runnerMovement',
          runner: 106,
          to: 'home',
          reason,
          pitchReference: selected
        }).problems
      ).deep.equals([])
      if (!following) {
        if (ballOne)
          for (const action of [strike, strike])
            expect(s.apply(action).problems).deep.equals([])
        expect(s.apply(close).problems).deep.equals([])
      }
      if (following) {
        const stale = s.actions.map(action =>
          action.type === 'runnerMovement' && action.pitchReference != null
            ? {
                ...action,
                pitchReference: { ...selected, index: selected.index + 1 }
              }
            : action
        )
        expect(returnPriorRunner(s.opening, stale, s.state, 104, 1)).equals(
          null
        )
      }
      await s.flush()
      const corrected = returnPriorRunner(
        s.opening,
        s.actions,
        s.state,
        104,
        1
      )!
      expect(corrected).not.equals(null)
      expect(s.sync(corrected.log, corrected.retainedEvents, true)).deep.equals(
        []
      )
      await s.flush()
      const reopened = await ScoringSession.open(
        store,
        s.gameId,
        {
          gamePk: s.gameId,
          teams: s.opening.gameData.teams,
          setup: setupOf(s.opening),
          rules: BASEBALL_GAME_RULES
        },
        { setTimer: () => null, clearTimer: () => undefined }
      )
      expect(baseIds(reopened.state)).deep.equals([104, null, null])
      expect(reopened.state.liveData.linescore.teams.away.runs).equals(1)
      const plays = reopened.state.liveData.plays
      const move = (
        following ? plays.currentPlay : plays.allPlays[0]
      )!.source.teamstation.runnerActions!.find(row => row.reason === reason)!
      expect(move.pitchReference).deep.equals({
        ...selected,
        index: selected.index - 1
      })
      const picture = reopened.picture()
      const saved = (following ? picture.current : picture.plays.get(0))!
      const events = saved.playEvents as Array<{
        details: { eventType?: string }
        count: { balls: number; strikes: number }
      }>
      const missed = events.find(
        e => e.details.eventType === (ballOne ? 'wild_pitch' : 'passed_ball')
      )!
      expect(missed.count).includes(
        ballOne ? { balls: 1, strikes: 0 } : { balls: 0, strikes: 3 }
      )
    })
  it('keeps ball two’s tag when a correction removes a delayed wild pitch on ball one', async () => {
    const { session: s, store } = priorRunnerFixture('occupied')
    const index = s.state.liveData.plays.currentPlay!.about.atBatIndex
    const actions: ScoringAction[] = [
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      {
        type: 'runnerMovement',
        runner: 100,
        to: '3B',
        reason: 'Wild Pitch',
        pitchReference: { atBatIndex: index, index: 1 }
      },
      {
        type: 'runnerMovement',
        runner: 101,
        to: '2B',
        reason: 'Wild Pitch',
        pitchReference: { atBatIndex: index, index: 0 }
      },
      ...Array<ScoringAction>(3).fill({ type: 'pitch', call: 'C' }),
      { type: 'gameFlow', kind: 'closePlay' }
    ]
    for (const action of actions)
      expect(s.apply(action).problems).deep.equals([])
    const before = s.picture().plays.get(index)!
    const ballTwo = tagTargets(before).find(target => target.eventIndex === 2)!
    expect(s.setEventTag(ballTwo.id, 'second pitch')).equals(true)
    await s.flush()

    const corrected = returnPriorRunner(s.opening, s.actions, s.state, 101, 1)!
    expect(corrected).not.equals(null)
    expect(s.sync(corrected.log, corrected.retainedEvents, true)).deep.equals(
      []
    )
    const after = s.picture().plays.get(index)!
    expect(tagTargets(after).find(target => target.eventIndex === 1)).includes({
      id: ballTwo.id,
      tag: 'second pitch'
    })
    await s.flush()
    const reopened = await ScoringSession.open(
      store,
      s.gameId,
      {
        gamePk: s.gameId,
        teams: s.opening.gameData.teams,
        setup: setupOf(s.opening),
        rules: BASEBALL_GAME_RULES
      },
      { setTimer: () => null, clearTimer: () => undefined }
    )
    expect(
      tagTargets(reopened.picture().plays.get(index)!).find(
        target => target.eventIndex === 1
      )
    ).includes({
      id: ballTwo.id,
      tag: 'second pitch'
    })
  })

  for (const unused of [false, true])
    it(`keeps tagged pitches when a corrected steal reservation is discarded${unused ? ' after the original close also discarded a reservation' : ''}`, async () => {
      const { session: s, store } = priorRunnerFixture('occupied')
      const index = s.state.liveData.plays.currentPlay!.about.atBatIndex
      const pitches: ScoringAction[] = [
        { type: 'pitch', call: 'B' },
        {
          type: 'pitch',
          call: 'B',
          beforeAdvances: [
            { reason: 'Steal', runners: [101] },
            ...(unused ? [{ reason: 'Other' as const, runners: [100] }] : [])
          ]
        },
        { type: 'runnerMovement', runner: 100, to: '3B', reason: 'Wild Pitch' },
        {
          type: 'runnerMovement',
          runner: 101,
          to: '2B',
          reason: 'Steal',
          advanceEvent: 1
        }
      ]
      for (const action of pitches)
        expect(s.apply(action).problems).deep.equals([])
      const close = (): void => {
        for (const action of [
          ...Array<ScoringAction>(3).fill({ type: 'pitch', call: 'C' }),
          { type: 'gameFlow', kind: 'closePlay' } as const
        ])
          expect(s.apply(action).problems).deep.equals([])
      }
      // Exercise a live pitch tag, and a tag saved on an already compacted play.
      if (unused) close()
      const play = unused ? s.picture().plays.get(index)! : s.picture().current!
      const targets = tagTargets(play)
      const ids = [0, 1, 2].map(
        i => targets.find(target => target.eventIndex === i)!.id
      )
      const [ballOne, steal, ballTwo] = ids
      for (const [i, tag] of [
        'first pitch',
        'stolen base',
        'second pitch'
      ].entries())
        expect(s.setEventTag(ids[i], tag)).equals(true)
      if (!unused) close()
      await s.flush()
      const corrected = returnPriorRunner(
        s.opening,
        s.actions,
        s.state,
        101,
        1
      )!
      expect(corrected).not.equals(null)
      expect(s.sync(corrected.log, corrected.retainedEvents, true)).deep.equals(
        []
      )

      const check = (session: ScoringSession): void => {
        expect(baseIds(session.state)).deep.equals([101, null, 100])
        const targets = tagTargets(session.picture().plays.get(index)!)
        expect(targets.find(target => target.eventIndex === 0)).includes({
          id: ballOne,
          tag: 'first pitch'
        })
        expect(targets.find(target => target.eventIndex === 1)).includes({
          id: ballTwo,
          tag: 'second pitch'
        })
        expect(
          targets.some(
            target => target.id === steal || target.tag === 'stolen base'
          )
        ).equals(false)
      }
      check(s)
      await s.flush()
      check(
        await ScoringSession.open(
          store,
          s.gameId,
          {
            gamePk: s.gameId,
            teams: s.opening.gameData.teams,
            setup: setupOf(s.opening),
            rules: BASEBALL_GAME_RULES
          },
          { setTimer: () => null, clearTimer: () => undefined }
        )
      )
    })

  for (const throws of [1, 2])
    it(`preserves ${throws} acknowledged pickoff identities when an earlier steal is removed`, async () => {
      const { session: s, store } = priorRunnerFixture('occupied')
      const actions: ScoringAction[] = [
        { type: 'baseRunning', kind: 'steal', runner: 100 },
        ...Array<ScoringAction>(throws).fill({
          type: 'baseRunning',
          kind: 'pickoff_safe',
          runner: 101
        }),
        ...Array<ScoringAction>(3).fill({ type: 'pitch', call: 'C' }),
        { type: 'gameFlow', kind: 'closePlay' }
      ]
      for (const action of actions)
        expect(s.apply(action).problems).deep.equals([])
      const index = s.state.liveData.plays.allPlays.at(-1)!.about.atBatIndex
      const before = s.picture().plays.get(index)!
      const targets = tagTargets(before).filter(
        target =>
          target.eventIndex != null &&
          (before.playEvents as Array<{ isPitch?: boolean }>)[target.eventIndex]
            .isPitch !== true
      )
      expect(targets).has.length(throws + 1)
      targets.forEach((target, i) =>
        expect(s.setEventTag(target.id, `throw ${i}`)).equals(true)
      )
      await s.flush()
      const expected = s.eventTargets
        .filter(target => targets.slice(1).some(old => old.id === target.id))
        .map(target => [target.id, target.tag])
      correct(s, 2)
      const after = s.picture().plays.get(index)!
      expect(
        tagTargets(after)
          .filter(
            target =>
              target.eventIndex != null &&
              (after.playEvents as Array<{ isPitch?: boolean }>)[
                target.eventIndex
              ].isPitch !== true
          )
          .map(target => [target.id, target.tag])
      ).deep.equals(expected)
      expect(s.eventTargets.some(target => target.id === targets[0].id)).equals(
        false
      )
      await s.flush()
      const reopened = await ScoringSession.open(
        store,
        s.gameId,
        {
          gamePk: s.gameId,
          teams: s.opening.gameData.teams,
          setup: setupOf(s.opening),
          rules: BASEBALL_GAME_RULES
        },
        { setTimer: () => null, clearTimer: () => undefined }
      )
      expect(
        reopened.eventTargets
          .filter(target => expected.some(([id]) => id === target.id))
          .map(target => [target.id, target.tag])
      ).deep.equals(expected)
    })
  it('refuses a stored steal reservation that names no event of the play', () => {
    const { session: s } = priorRunnerFixture('occupied')
    expect(
      s.apply({
        type: 'pitch',
        call: 'B',
        beforeAdvances: [{ reason: 'Steal', runners: [101] }]
      }).problems
    ).deep.equals([])
    const detail = s.state.liveData.plays.currentPlay!.source.teamstation
    detail.chainErrors![0].event = 99
    expect(
      s.apply({
        type: 'runnerMovement',
        runner: 101,
        to: '2B',
        reason: 'Steal',
        advanceEvent: 99
      }).problems
    ).deep.equals([
      { code: 'illegal', message: 'Choose a reserved advance for this runner' }
    ])
    expect(detail.chainErrors![0].runners).deep.equals([101])
  })

  it('does not offer an awarded home-run runner a return while the batter retains the home run', () => {
    const { session: s } = priorRunnerFixture('occupied')
    const log = [...s.actions]
    const result = log.findLastIndex(action => action.type === 'result')
    log[result] = { type: 'result', eventType: 'home_run' }
    expect(s.sync(log)).deep.equals([])
    expect(
      priorRunners(s.state).some(candidate => candidate.runner === 100)
    ).equals(false)
    expect(returnPriorRunner(s.opening, s.actions, s.state, 100, 3)).equals(
      null
    )
    const open = applyActions(s.opening, log.slice(0, -1)).state
    expect(
      applyActions(open, [
        { type: 'runnerMovement', runner: 100, to: '3B', reason: 'Back' }
      ]).problems
    ).not.deep.equals([])
    expect(s.state.liveData.linescore.teams.away.runs).equals(2)
  })
  for (const reason of ['Throwing Error', 'Fielding Error'] as const)
    it(`keeps a run scored on a shared ${reason} when the trailing runner returns`, async () => {
      const { session: s, store } = priorRunnerFixture('occupied')
      expect(
        s.apply({ type: 'baseRunning', kind: 'steal', runner: 100 }).problems
      ).deep.equals([])
      expect(
        s.apply({
          type: 'runnerMovement',
          runner: 100,
          to: 'home',
          reason,
          error: 207
        }).problems
      ).deep.equals([])
      const errorEvent = previousRunnerError(s.state, reason, 207)!
      expect(
        s.apply({
          type: 'runnerMovement',
          runner: 101,
          to: '2B',
          reason,
          error: 207,
          errorEvent
        }).problems
      ).deep.equals([])
      for (const action of [
        ...Array<ScoringAction>(3).fill({ type: 'pitch', call: 'C' }),
        { type: 'gameFlow', kind: 'closePlay' },
        { type: 'pitch', call: 'B' }
      ] as ScoringAction[])
        expect(s.apply(action).problems).deep.equals([])
      // The runner who scored on the error has left the field.
      expect(priorRunners(s.state)).deep.equals([
        { runner: 101, from: 2, to: 1 }
      ])
      expect(returnPriorRunner(s.opening, s.actions, s.state, 100, 3)).equals(
        null
      )
      const before = copyState(s.picture().current)
      const eventCount =
        s.state.liveData.plays.allPlays.at(-1)!.playEvents.length
      const original = JSON.stringify({
        opening: s.opening,
        state: s.state,
        log: s.actions
      })
      const proposed = returnPriorRunner(s.opening, s.actions, s.state, 101, 1)!
      expect(proposed).not.equals(null)
      expect(
        JSON.stringify({ opening: s.opening, state: s.state, log: s.actions })
      ).equals(original)
      expect(s.sync(proposed.log)).deep.equals([])
      expect(baseIds(s.state)).deep.equals([101, null, null])
      expect(s.state.liveData.linescore.teams.away.runs).equals(1)
      expect(s.state.liveData.linescore.teams.home.errors).equals(1)
      const play = s.state.liveData.plays.allPlays.at(-1)!
      expect(play.playEvents).has.length(eventCount)
      expect(
        play.runners.filter(row => row.details.runner.id === 101)
      ).has.length(0)
      expect(
        play.runners.findLast(row => row.details.runner.id === 100)!.credits[0]
          .player?.id
      ).equals(207)
      expect(s.picture().current).deep.equals(before)
      await s.flush()
      const reopened = await ScoringSession.open(
        store,
        s.gameId,
        {
          gamePk: s.gameId,
          teams: s.opening.gameData.teams,
          setup: setupOf(s.opening),
          rules: BASEBALL_GAME_RULES
        },
        { setTimer: () => null, clearTimer: () => undefined }
      )
      expect(baseIds(reopened.state)).deep.equals([101, null, null])
      expect(
        reopened.state.liveData.plays.allPlays.at(-1)!.runners
      ).deep.equals(play.runners)
    })
  it('forgets removed pitch identities before the same pitch is scored again without a subscriber', async () => {
    const { session: s, store } = priorRunnerFixture('pitched')
    const removed = s.eventTargets.at(-1)!
    expect(s.setEventTag(removed.id, 'Great pitch')).equals(true)
    await s.flush()
    expect(s.sync(s.actions.slice(0, -1))).deep.equals([])
    expect(s.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    const replacement = s.eventTargets.at(-1)!
    expect(replacement.id).not.equals(removed.id)
    expect(replacement.tag).equals(null)
    await s.flush()
    const reopened = await ScoringSession.open(
      store,
      s.gameId,
      {
        gamePk: s.gameId,
        teams: s.opening.gameData.teams,
        setup: setupOf(s.opening),
        rules: BASEBALL_GAME_RULES
      },
      { setTimer: () => null, clearTimer: () => undefined }
    )
    expect(reopened.eventTargets.at(-1)).deep.equals(replacement)
  })
  for (const kind of ['steal', 'defensive_indifference'] as const)
    it(`preserves an earlier implicit ${kind} when removing a hit offer`, () => {
      const { session: s } = priorRunnerFixture('second')
      expect(
        s.sync(
          s.actions.map(action =>
            action.type === 'baseRunning' ? { ...action, kind } : action
          )
        )
      ).deep.equals([])
      const previous = copyState(s.state.liveData.plays.allPlays.at(-1))!
      correct(s, 2)
      const play = s.state.liveData.plays.allPlays.at(-1)!
      expect(play.playEvents).deep.equals(previous.playEvents)
      expect(
        play.runners
          .filter(row => row.details.runner.id === 100)
          .map(row => [row.movement.start, row.movement.end])
      ).deep.equals([[1, 2]])
      expect(
        s.actions.some(
          action => action.type === 'baseRunning' && action.kind === kind
        )
      ).equals(true)
    })
  for (const kind of ['wild_pitch', 'passed_ball'] as const)
    it(`returns a ${kind} advance without changing another runner`, () => {
      const { session: s } = priorRunnerFixture('occupied')
      for (const action of [
        { type: 'pitch', call: 'B' },
        {
          type: 'batteryEvent',
          kind,
          advances: [
            { runner: 100, to: '3B' },
            { runner: 101, to: '2B' }
          ]
        },
        ...Array<ScoringAction>(3).fill({ type: 'pitch', call: 'C' }),
        { type: 'gameFlow', kind: 'closePlay' },
        { type: 'pitch', call: 'B' }
      ] as ScoringAction[])
        expect(s.apply(action).problems).deep.equals([])
      // Return the trailing runner first, leaving second free for the leader.
      const trailing = returnPriorRunner(s.opening, s.actions, s.state, 101, 1)!
      expect(trailing).not.equals(null)
      expect(s.sync(trailing.log)).deep.equals([])
      expect(baseIds(s.state)).deep.equals([101, null, 100])
      correct(s, 2)
      expect(baseIds(s.state)).deep.equals([101, 100, null])
    })
  for (const base of ['2B', '3B'] as const)
    it(`corrects a manual placement at ${base}`, () => {
      const { session: s } = priorRunnerFixture('first')
      expect(
        s.sync([
          { type: 'result', eventType: 'manual_placement', base },
          { type: 'gameFlow', kind: 'closePlay' }
        ])
      ).deep.equals([])
      correct(s, base === '2B' ? 1 : 2)
    })
  it('corrects a placed runner before a closed strikeout', () => {
    const { session: s } = priorRunnerFixture('first')
    expect(
      s.sync([
        { type: 'gameFlow', kind: 'placeRunner', runner: 108, base: '2B' },
        ...Array<ScoringAction>(3).fill({ type: 'pitch', call: 'C' }),
        { type: 'gameFlow', kind: 'closePlay' }
      ])
    ).deep.equals([])
    const correction = returnPriorRunner(s.opening, s.actions, s.state, 108, 1)!
    expect(correction).not.equals(null)
    expect(s.sync(correction.log)).deep.equals([])
    expect(baseIds(s.state)).deep.equals([108, null, null])
  })
  it('preserves acknowledged current pitch tags and identities through notifications and reopen', async () => {
    const { session: s, store } = priorRunnerFixture('pitched')
    const target = s.eventTargets[0]
    expect(s.setEventTag(target.id, 'Great pitch')).equals(true)
    await s.flush()
    const before = copyState(s.eventTargets)
    const heard: unknown[] = []
    const unsubscribe = s.subscribe(() => heard.push(copyState(s.eventTargets)))
    correct(s, 1)
    expect(heard).has.length(1)
    expect(heard[0]).deep.equals(before)
    expect(s.eventTargets).deep.equals(before)
    unsubscribe()
    await s.flush()
    const reopened = await ScoringSession.open(
      store,
      s.gameId,
      {
        gamePk: s.gameId,
        teams: s.opening.gameData.teams,
        setup: setupOf(s.opening),
        rules: BASEBALL_GAME_RULES
      },
      { setTimer: () => null, clearTimer: () => undefined }
    )
    expect(reopened.eventTargets).deep.equals(before)
  })
  for (const [eventType, to] of [
    ['double', 1],
    ['triple', 2]
  ] as const)
    it(`shortens a result-derived ${eventType} without adding an event`, async () => {
      const { session: s } = priorRunnerFixture('pitched')
      const log = s.actions
        .filter(action => action.type !== 'runnerMovement')
        .map(action =>
          action.type === 'result' ? { ...action, eventType } : action
        )
      expect(s.sync(log)).deep.equals([])
      const current = copyState(s.picture().current)
      const previous = copyState(s.state.liveData.plays.allPlays.at(-1))!
      correct(s, to)
      const changed = s.state.liveData.plays.allPlays.at(-1)!
      expect(changed.result.eventType).equals(
        ['single', 'double', 'triple'][to - 1]
      )
      expect(changed.runners.at(-1)!.movement.end).equals(to)
      expect(changed.playEvents).deep.equals(previous.playEvents)
      expect(s.picture().current!.playEvents).deep.equals(current!.playEvents)
      expect(storedRecordOf(s.picture().current)!.actionTimes).deep.equals(
        storedRecordOf(current)!.actionTimes
      )
      expect(s.state.liveData.linescore.teams.away.runs).equals(0)
      expect(changed.result.rbi).equals(0)
      await s.flush()
    })
  it('keeps the other runner on third when the batter returns after a double', () => {
    const { session: s } = priorRunnerFixture('occupied')
    const log = [...s.actions]
    const lastResult = log.findLastIndex(action => action.type === 'result')
    log[lastResult] = { type: 'result', eventType: 'double' }
    expect(s.sync(log)).deep.equals([])
    const before = s.state.liveData.plays.allPlays.at(-1)!
    const corrected = returnPriorRunner(s.opening, s.actions, s.state, 101, 1)!
    expect(corrected).not.equals(null)
    expect(s.sync(corrected.log)).deep.equals([])
    expect(baseIds(s.state)).deep.equals([101, null, 100])
    expect(s.state.liveData.plays.allPlays.at(-1)!.playEvents).deep.equals(
      before.playEvents
    )
  })
  it('removes the originating steal before a completed strikeout, preserving next pitches', () => {
    const { session: s } = priorRunnerFixture('first')
    for (const action of [
      { type: 'baseRunning', kind: 'steal', runner: 100 },
      ...Array<ScoringAction>(3).fill({ type: 'pitch', call: 'C' }),
      { type: 'gameFlow', kind: 'closePlay' },
      { type: 'pitch', call: 'B' }
    ] as ScoringAction[])
      expect(s.apply(action).problems).deep.equals([])
    const current = copyState(s.picture().current)
    correct(s, 2)
    expect(baseIds(s.state)).deep.equals([null, 100, null])
    expect(
      s.state.liveData.plays.allPlays
        .at(-1)!
        .runners.some(row => row.details.runner.id === 100)
    ).equals(false)
    expect(s.picture().current!.playEvents).deep.equals(current!.playEvents)
    expect(storedRecordOf(s.picture().current)!.actionTimes).deep.equals(
      storedRecordOf(current)!.actionTimes
    )
  })
  it('removes a trailer offer pushed back by a home return, preserving its earlier steal through reopen', async () => {
    const { session: s, store } = priorRunnerFixture('second')
    for (const action of [
      { type: 'baseRunning', kind: 'steal', runner: 101 },
      { type: 'ballInPlay', contact: 'swing', fielder: 207 },
      { type: 'result', eventType: 'single' },
      { type: 'runnerMovement', runner: 100, to: '3B' },
      { type: 'gameFlow', kind: 'closePlay' }
    ] as ScoringAction[])
      expect(s.apply(action).problems).deep.equals([])
    expect(baseIds(s.state)).deep.equals([102, 101, 100])
    const play = s.state.liveData.plays.allPlays.at(-1)!
    const rows = play.runners.filter(row => row.details.runner.id === 101)
    expect(
      rows.map(row => [
        row.movement.start,
        row.movement.end,
        row.details.movementReason
      ])
    ).deep.equals([[1, 2, 'Steal']])
    expect(
      play.source.teamstation
        .runnerActions!.filter(row => row.runner.id === 101)
        .map(row => [row.origin, row.destination, row.reason])
    ).deep.equals([[1, 2, 'Steal']])
    await s.flush()
    const reopened = await ScoringSession.open(
      store,
      s.gameId,
      {
        gamePk: s.gameId,
        teams: s.opening.gameData.teams,
        setup: setupOf(s.opening),
        rules: BASEBALL_GAME_RULES
      },
      { setTimer: () => null, clearTimer: () => undefined }
    )
    expect(baseIds(reopened.state)).deep.equals([102, 101, 100])
    expect(reopened.state.liveData.plays.allPlays.at(-1)!.runners).deep.equals(
      play.runners
    )
  })
  it('does not offer a drag back after an optional advance from third was called safe at home', () => {
    const { session: s } = priorRunnerFixture('home')
    expect(baseIds(s.state)).deep.equals([101, null, null])
    expect(s.state.liveData.linescore.teams.away.runs).equals(1)
    expect(priorRunners(s.state)).deep.equals([])
    expect(returnPriorRunner(s.opening, s.actions, s.state, 100, 3)).equals(
      null
    )
    expect(baseIds(s.state)).deep.equals([101, null, null])
    expect(s.state.liveData.linescore.teams.away.runs).equals(1)
    const offered = priorRunnerFixture('second').session
    expect(priorRunners(offered.state)).deep.equals([
      { runner: 100, from: 3, to: 2 }
    ])
  })
  for (const [scenario, to] of [
    ['first', 1],
    ['second', 2],
    ['pitched', 1]
  ] as const)
    it(`returns to ${to} for ${scenario}, retaining the current at-bat`, async () => {
      const { session: s, store } = priorRunnerFixture(scenario)
      const before = copyState(s.picture().current)
      const previous = s.state.liveData.plays.allPlays.at(-1)!
      const next = correct(s, to)
      expect(baseIds(s.state)[to - 1]).equals(100)
      const now = s.picture().current!
      expect(now.matchup).deep.equals(before!.matchup)
      expect(now.count).deep.equals(before!.count)
      expect(now.playEvents).deep.equals(before!.playEvents)
      expect(storedRecordOf(now)!.actions).deep.equals(
        storedRecordOf(before)!.actions
      )
      expect(storedRecordOf(now)!.actionTimes).deep.equals(
        storedRecordOf(before)!.actionTimes
      )
      expect(storedRecordOf(forPlayback(now))!.actionTimes).deep.equals(
        storedRecordOf(forPlayback(before))!.actionTimes
      )
      const changed = s.state.liveData.plays.allPlays.at(-1)!
      expect(changed.playEvents.length).at.most(previous.playEvents.length)
      expect(
        changed.runners.some(
          row => row.details.runner.id === 100 && row.movement.end > to
        )
      ).equals(false)
      expect(
        changed.source.teamstation.runnerActions?.some(
          row => row.runner.id === 100 && row.destination > to
        )
      ).equals(false)
      expect(applyActions(s.opening, next.log).state).deep.equals(s.state)
      await s.flush()
      const reopened = await ScoringSession.open(
        store,
        s.gameId,
        {
          gamePk: s.gameId,
          teams: s.opening.gameData.teams,
          setup: setupOf(s.opening),
          rules: BASEBALL_GAME_RULES
        },
        { setTimer: () => null, clearTimer: () => undefined }
      )
      expect(baseIds(reopened.state)[to - 1]).equals(100)
      expect(
        storedRecordOf(reopened.picture().current)!.actionTimes
      ).deep.equals(storedRecordOf(now)!.actionTimes)
      expect(reopened.picture().current!.playEvents).deep.equals(now.playEvents)
      expect(reopened.undo().problems).deep.equals([])
    })
  it('keeps an open hit return unprompted and removes only its offered advance', () => {
    const { session: s } = priorRunnerFixture('open')
    expect(priorRunners(s.state)).deep.equals([])
    expect(
      s.apply({ type: 'runnerMovement', runner: 100, to: '2B' }).problems
    ).deep.equals([])
    expect(
      s.state.liveData.plays.currentPlay!.runners.filter(
        row => row.details.runner.id === 100 && row.details.byAction !== true
      )
    ).deep.equals([])
    expect(
      s.apply({ type: 'runnerMovement', runner: 100, to: '3B' }).problems
    ).deep.equals([])
    expect(baseIds(s.state)[2]).equals(100)
  })
  it('rejects occupied, wrong, nonadjacent and absent prior runners atomically', () => {
    const { session: s } = priorRunnerFixture('occupied')
    const before = JSON.stringify(s.picture())
    expect(returnPriorRunner(s.opening, s.actions, s.state, 100, 1)).equals(
      null
    )
    const first = priorRunnerFixture('first').session
    expect(
      returnPriorRunner(first.opening, first.actions, first.state, 999, 1)
    ).equals(null)
    expect(
      returnPriorRunner(first.opening, first.actions, first.state, 100, 3)
    ).equals(null)
    expect(priorRunners(first.opening)).deep.equals([])
    expect(JSON.stringify(s.picture())).equals(before)
  })
  it('rejects a newly proposed return after a later runner advance or substitution', () => {
    for (const action of [
      { type: 'baseRunning', kind: 'steal', runner: 100 },
      { type: 'lineup', kind: 'runner', side: 'away', base: '2B', player: 108 }
    ] as const) {
      const { session: s } = priorRunnerFixture('first')
      const result = s.apply(action)
      expect(result.problems).deep.equals([])
      const before = copyState(s.state)
      const log = [...s.actions]
      const times = copyState(storedRecordOf(s.picture().current)!.actionTimes)
      expect(
        returnPriorRunner(
          s.opening,
          s.actions,
          s.state,
          100,
          action.type === 'baseRunning' ? 2 : 1
        )
      ).equals(null)
      expect(JSON.stringify(s.state)).equals(JSON.stringify(before))
      expect(s.actions).deep.equals(log)
      expect(storedRecordOf(s.picture().current)!.actionTimes).deep.equals(
        times
      )
    }
  })
  it('rejects a changed half and a completed game', () => {
    const { session: s } = priorRunnerFixture('first')
    const changed = copyState(s.state)
    changed.liveData.plays.currentPlay!.about.halfInning = 'bottom'
    expect(priorRunners(changed)).deep.equals([])
    changed.liveData.plays.currentPlay!.about.halfInning = 'top'
    changed.final = true
    expect(priorRunners(changed)).deep.equals([])
  })
  it('refuses an inconsistent log rather than committing a partial replay', () => {
    const { session: s } = priorRunnerFixture('first')
    expect(returnPriorRunner(s.opening, [], s.state, 100, 1)).equals(null)
    expect(
      returnPriorRunner(
        s.opening,
        [{ type: 'runnerMovement', runner: 999, to: '2B' }],
        s.state,
        100,
        1
      )
    ).equals(null)
    const implicit = [
      ...s.actions.slice(0, -1),
      { type: 'pitch', call: 'B' }
    ] as const
    const state = applyActions(s.opening, implicit).state
    expect(returnPriorRunner(s.opening, implicit, state, 100, 1)).equals(null)
  })
  it('shortens an explicit multi-base advance', () => {
    const { session: s } = priorRunnerFixture('first')
    const log = [...s.actions]
    log[2] = { type: 'runnerMovement', runner: 100, to: '3B' }
    expect(s.sync(log)).deep.equals([])
    correct(s, 2)
    expect(baseIds(s.state)).deep.equals([null, 100, null])
  })
  it('rejects a candidate whose at-bat no longer matches the replay', () => {
    const { session: s } = priorRunnerFixture('first')
    const state = copyState(s.state)
    state.liveData.plays.currentPlay!.count.balls = 3
    expect(returnPriorRunner(s.opening, s.actions, state, 100, 1)).equals(null)
  })
  it('preserves unknown legacy pitch times through correction and save', async () => {
    const { session: s, store } = priorRunnerFixture('pitched')
    await s.flush()
    const loaded = await store.load(s.gameId)
    const current = loaded.currentPlay as unknown as {
      teamStation: { actionTimes?: unknown; playbackTimes?: unknown }
    }
    delete current.teamStation.actionTimes
    delete current.teamStation.playbackTimes
    const legacyStore = { load: async () => loaded, save: store.save }
    const legacy = await ScoringSession.open(
      legacyStore,
      s.gameId,
      {
        gamePk: s.gameId,
        teams: s.opening.gameData.teams,
        setup: setupOf(s.opening),
        rules: BASEBALL_GAME_RULES
      },
      { setTimer: () => null, clearTimer: () => undefined }
    )
    const before = storedRecordOf(legacy.picture().current)!.actionTimes
    correct(legacy, 1)
    expect(storedRecordOf(legacy.picture().current)!.actionTimes).deep.equals(
      before
    )
    await legacy.flush()
  })
  it('preserves an unrelated pitching change and its current pitches', () => {
    const { session: s } = priorRunnerFixture('pitched')
    expect(
      s.apply({
        type: 'lineup',
        kind: 'position',
        side: 'home',
        player: 207,
        position: 'P'
      }).problems
    ).deep.equals([])
    const before = copyState(s.picture().current)
    correct(s, 1)
    expect(s.picture().current!.playEvents).deep.equals(before!.playEvents)
    expect(storedRecordOf(s.picture().current)!.actionTimes).deep.equals(
      storedRecordOf(before)!.actionTimes
    )
    expect(s.state.liveData.linescore.defense.P!.id).equals(207)
  })
  describe('scorers leave the field (U21, U22)', () => {
    const single: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing', fielder: 207 },
      { type: 'result', eventType: 'single' },
      { type: 'gameFlow', kind: 'closePlay' }
    ]
    for (const loaded of [false, true])
      for (const homeRunKind of ['in-park', 'out-of-park'] as const)
        it(`offers nobody after a ${homeRunKind} home run with the bases ${loaded ? 'loaded' : 'empty'}`, () => {
          const { session: s } = priorRunnerFixture('occupied')
          const log: ScoringAction[] = [
            ...(loaded ? [...single, ...single, ...single] : []),
            {
              type: 'ballInPlay',
              contact: 'swing',
              fielder: 208,
              homeRunKind
            },
            { type: 'result', eventType: 'home_run' },
            { type: 'gameFlow', kind: 'closePlay' }
          ]
          expect(s.sync(log)).deep.equals([])
          const play = s.state.liveData.plays.allPlays.at(-1)!
          expect(play.result.eventType).equals('home_run')
          expect(play.source.teamstation.homeRunKind).equals(homeRunKind)
          const scorers = play.runners.map(row => row.details.runner.id)
          expect(scorers).length(loaded ? 4 : 1)
          expect(baseIds(s.state)).deep.equals([null, null, null])
          expect(priorRunners(s.state)).deep.equals([])
          for (const runner of scorers)
            expect(
              returnPriorRunner(s.opening, s.actions, s.state, runner, 3)
            ).equals(null)
          expect(s.state.liveData.linescore.teams.away.runs).equals(
            loaded ? 4 : 1
          )
        })
    it('offers nobody after a runner from second is dragged home on a single and called safe', () => {
      const { session: s } = priorRunnerFixture('occupied')
      expect(baseIds(s.state)).deep.equals([101, 100, null])
      for (const action of [
        { type: 'ballInPlay', contact: 'swing', fielder: 207 },
        { type: 'result', eventType: 'single' },
        { type: 'runnerMovement', runner: 100, to: 'home' },
        { type: 'gameFlow', kind: 'closePlay' }
      ] as ScoringAction[])
        expect(s.apply(action).problems).deep.equals([])
      const play = s.state.liveData.plays.allPlays.at(-1)!
      const row = play.runners.findLast(item => item.details.runner.id === 100)!
      // The single put him on third; the drag took him on home.
      expect([row.movement.start, row.movement.end]).deep.equals([3, 4])
      expect(row.details.movementReason).equals('Advance')
      expect(s.state.liveData.linescore.teams.away.runs).equals(1)
      expect(priorRunners(s.state)).deep.equals([])
      expect(returnPriorRunner(s.opening, s.actions, s.state, 100, 3)).equals(
        null
      )
      expect(s.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
      expect(priorRunners(s.state)).deep.equals([])
      expect(s.state.liveData.linescore.teams.away.runs).equals(1)
    })
  })
})
