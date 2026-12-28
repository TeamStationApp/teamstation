import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import {
  statisticsForAction,
  statisticsForCount,
  type StatisticsStep,
  statisticsWindow
} from '../../common/gameStatistics'
import { asGumboPlay, type GumboPlay } from '../../common/gumboPlay'
import { replayBoxScore } from '../../common/replay/replayBoxScore'
import { stateBefore } from '../../common/replay/replayRewind'
import { replaySourceOf } from '../../common/replay/replaySource'
import { boardLineOf, boardLineOfPlays } from '../../common/scoring/boardLine'
import {
  currentDocumentOf,
  documentOf,
  PlayFolder
} from '../../common/scoring/document'
import * as gumbo from '../../common/scoring/gumbo'
import type { StoredGame } from '../../common/scoring/session'
import { type GameState, setupOf } from '../../common/scoring/state'
import {
  finalGame,
  importedThenReopenedGame,
  importedThenScoredGame,
  inProgressGame,
  replayContext,
  SHORT_FIELDER,
  shortFielderGame,
  TEN_FIELDER_RULES
} from '../../test/replayGameFixture'
import { statisticsQuery } from './gameStatistics'
import {
  historicalStatistics,
  importedStatistics
} from './historicalStatistics'

const context = replayContext()
const game = {
  id: context.gamePk,
  homeTeamId: context.teams.home.id,
  awayTeamId: context.teams.away.id,
  homeTeamName: 'Hosts',
  awayTeamName: 'Visitors'
}
const imported = JSON.parse(
  readFileSync(join(__dirname, '../stats/fixtures/imported1.json'), 'utf8')
) as { plays: GumboPlay[] }

type Replay = typeof gumbo.replayPlays

/** Runs `body` with every caller's `replayPlays` going through `through`. */
function withReplays<T>(through: (real: Replay) => Replay, body: () => T): T {
  const module = gumbo as unknown as { replayPlays: Replay }
  const real = module.replayPlays
  module.replayPlays = through(real)
  try {
    return body()
  } finally {
    module.replayPlays = real
  }
}

/**
 * The same boxes made the long way: the starting box from a replay of its
 * own, every play counted at every step, and a folder for each document.
 */
function stepByStep(stored: StoredGame): {
  initial: ReturnType<typeof replayBoxScore> | null
  boxes: Array<Omit<StatisticsStep, 'at'>>
} {
  const plays = [...stored.plays].sort(
    (a, b) => a.about.atBatIndex - b.about.atBatIndex
  )
  const first = plays.findIndex(play => gumbo.storedRecordOf(play) != null)
  const prefix = first < 0 ? plays : plays.slice(0, first)
  const boxes: Array<Omit<StatisticsStep, 'at'>> = prefix.map((_, index) => ({
    position: null,
    ...importedStatistics(game, prefix.slice(0, index + 1))
  }))
  const source = replaySourceOf(game, stored)
  if (source == null) return { initial: null, boxes }
  const importedIndices = new Set(prefix.map(play => play.about.atBatIndex))
  const documents = (state: GameState): GumboPlay[] => {
    const { allPlays, currentPlay } = state.liveData.plays
    const { away, home } = state.liveData.linescore.teams
    const stamp = { setupBefore: setupOf(state), actions: [] }
    return [
      ...allPlays
        .filter(play => !importedIndices.has(play.about.atBatIndex))
        .map(play => documentOf(state, play, stamp)),
      ...(currentPlay == null
        ? []
        : [
            asGumboPlay({
              ...currentDocumentOf(state, currentPlay, stamp),
              result: {
                ...currentPlay.result,
                eventType:
                  currentPlay.result.eventType === ''
                    ? 'game_advisory'
                    : currentPlay.result.eventType,
                awayScore: away.runs,
                homeScore: home.runs
              }
            })
          ])
    ]
  }
  const taken = new Map<number, number>()
  gumbo.replayPlays(stored, source.context, (state, atBatIndex) => {
    const actionIndex = taken.get(atBatIndex) ?? 0
    taken.set(atBatIndex, actionIndex + 1)
    const box = replayBoxScore(state)
    boxes.push({
      position: { atBatIndex, actionIndex },
      ...(prefix.length === 0
        ? { box, message: null }
        : importedStatistics(
            game,
            [...prefix, ...documents(state)],
            box,
            boardLineOf(state, boardLineOfPlays(prefix))
          ))
    })
  })
  return {
    initial: prefix.length === 0 ? replayBoxScore(source.timeline.start) : null,
    boxes
  }
}

describe('unified historical game statistics', function () {
  this.timeout(60000)
  it('reconstructs imported games at completed plays without native records', () => {
    const all = historicalStatistics(game, {
      plays: imported.plays,
      currentPlay: null
    })
    expect(all.initial).equals(null)
    expect(all.boxes.length).equals(imported.plays.length)
    expect(all.boxes[0].box?.away.runs).equals(0)
    expect(all.boxes.at(-1)?.box?.home.runs).equals(11)
    expect(all.boxes.at(-1)?.box?.away.runs).equals(3)
    expect(all.boxes.at(-1)?.box?.away.batting.length).greaterThan(0)
    expect(
      statisticsWindow(all.boxes, { at: all.boxes[0].at - 1 })
    ).deep.equals([])
    expect(
      statisticsWindow(all.boxes, { at: all.boxes[0].at })[0].box?.home.runs
    ).equals(0)
  })
  it('gives an imported game’s pitchers their LBFP part way and at the end, and none without its pitches', () => {
    // The visitors' first four batters, then after the hosts' half two more.
    const pitches = [3, 3, 1, 2, 1, 1, 1, 1, 0, 3, 4]
    const plays = pitches.map((length, index) => ({
      ...imported.plays[index],
      playEvents: Array.from({ length }, (_, pitch) => ({
        index: pitch,
        isPitch: true,
        details: { call: { code: 'B' } }
      }))
    }))
    const thrown = (list: GumboPlay[]): unknown[] =>
      importedStatistics(game, list).box!.home.pitching.map(line => [
        line.pc,
        line.lbfp
      ])
    expect(thrown(plays.slice(0, 4))).deep.equals([[9, 8]])
    expect(thrown(plays)).deep.equals([[16, 13]])
    expect(thrown(imported.plays.slice(0, 4))).deep.equals([[null, null]])
  })
  it('orders imported pitchers by mound appearance even when they batted earlier', () => {
    const plays = [
      [100, 200, 'top'],
      [101, 200, 'top'],
      [201, 101, 'bottom'],
      [200, 100, 'bottom']
    ].map(([batter, pitcher, halfInning], atBatIndex) => ({
      about: { inning: 1, atBatIndex, halfInning },
      count: { outs: 0 },
      result: { eventType: 'walk', awayScore: 0, homeScore: 0 },
      matchup: { batter: { id: batter }, pitcher: { id: pitcher } },
      runners: [
        {
          details: { runner: { id: batter }, eventType: 'walk' },
          movement: { start: null, end: '1B', isOut: false }
        }
      ]
    })) as GumboPlay[]
    expect(
      importedStatistics(game, plays.slice(0, 3)).box?.away.pitching.map(
        row => row.id
      )
    ).deep.equals([101])
    expect(
      importedStatistics(game, plays).box?.away.pitching.map(row => row.id)
    ).deep.equals([101, 100])
    expect(
      importedStatistics(game, plays).box?.home.batting.map(row => row.id)
    ).deep.equals([201, 200])
  })
  it('keeps native substitution chains when imported counts are merged', () => {
    const plays = [201, 200, 202].map((id, atBatIndex) => ({
      about: { inning: 1, atBatIndex, halfInning: 'bottom' },
      count: { outs: 0 },
      result: { eventType: 'walk', awayScore: 0, homeScore: 0 },
      matchup: { batter: { id }, pitcher: { id: 100 } },
      runners: [
        {
          details: { runner: { id }, eventType: 'walk' },
          movement: { start: null, end: '1B', isOut: false }
        }
      ]
    })) as GumboPlay[]
    const template = importedStatistics(game, plays).box!
    const [starter, nextSlot, substitute] = template.home.batting
    template.home.batting = [starter, { ...substitute, sub: true }, nextSlot]
    const result = importedStatistics(game, plays, template).box!
    expect(
      result.home.batting.map(row => [row.id, row.sub, row.bb])
    ).deep.equals([
      [201, false, 1],
      [202, true, 1],
      [200, false, 1]
    ])
  })
  it('keeps native replay parity including the initial lineup and final out', async () => {
    const stored = await finalGame()
    const source = replaySourceOf(game, stored)!
    const stats = historicalStatistics(game, stored)
    expect(stats.initial).deep.equals(replayBoxScore(source.timeline.start))
    expect(stats.boxes.at(-1)?.box).deep.equals(
      replayBoxScore(source.timeline.end)
    )
    expect(stats.boxes.every(step => Number.isFinite(step.at))).equals(true)
    expect(statisticsForAction(stats, null)).deep.equals(stats.initial)
    const first = stats.boxes[0]
    expect(statisticsForAction(stats, first.position)).deep.equals(first.box)
  })
  it('folds the boxes with the rules the game serves, and a Baseball game as before', async () => {
    const stored = await shortFielderGame()
    // With its ten fielders the short fielder's catch is an out, and he
    // bats tenth in the home box.
    const ten = historicalStatistics(
      { ...game, rules: TEN_FIELDER_RULES },
      stored
    )
    const last = ten.boxes.at(-1)?.box
    expect(last?.home.pitching.map(line => line.outs)).deep.equals([1])
    expect(last?.home.batting.map(row => row.id).at(-1)).equals(
      SHORT_FIELDER.gumboId
    )
    // Baseball's nine fielders have nobody at SF: the same plays fold no box
    // past the starting one, and no out.
    for (const rules of [undefined, BASEBALL_GAME_RULES]) {
      const nine = historicalStatistics({ ...game, rules }, stored)
      expect(nine.boxes).deep.equals([])
      expect(nine.initial?.home.pitching.map(line => line.outs)).deep.equals([
        0
      ])
    }
    const final = await finalGame()
    expect(
      historicalStatistics({ ...game, rules: BASEBALL_GAME_RULES }, final)
    ).deep.equals(historicalStatistics(game, final))
  })
  it('matches the replay action cursor at every delivery boundary, including close-play actions', async () => {
    const stored = await finalGame()
    const source = replaySourceOf(game, stored)!
    const stats = historicalStatistics(game, stored)
    let count = 0
    for (let index = 0; index < source.timeline.steps.length; index++) {
      expect(statisticsForCount(stats, count), `step ${index}`).deep.equals(
        replayBoxScore(stateBefore(source.timeline, index))
      )
      count += source.timeline.steps[index].actions.length
    }
    expect(statisticsForCount(stats, count)).deep.equals(
      replayBoxScore(source.timeline.end)
    )
  })
  it('counts imported prefixes together with subsequent native actions', async () => {
    const stored = await importedThenScoredGame()
    const stats = historicalStatistics(game, stored)
    expect(
      stats.boxes.some(step => step.position === null && step.box !== null)
    ).equals(true)
    expect(
      stats.boxes.some(step => step.position !== null && step.box !== null)
    ).equals(true)
    const final = stats.boxes.at(-1)?.box
    expect(final?.home.innings).deep.equals([1, 2, null])
    expect([
      final?.away.hits,
      final?.home.hits,
      final?.home.errors
    ]).deep.equals([2, 3, 1])
    expect(stats.boxes.at(-1)?.box?.from).equals(null)
    expect(stats.boxes.at(-1)?.box?.away.runs).equals(
      stored.plays.at(-1)?.result.awayScore
    )
  })
  it('gives the boxes a whole count of every step does, from one replay (U3)', async () => {
    const games: Array<[string, StoredGame, number]> = [
      ['scored', await finalGame(), 1],
      ['in progress', await inProgressGame(), 1],
      ['imported', { plays: imported.plays, currentPlay: null }, 0],
      ['imported, then scored', await importedThenScoredGame(), 1],
      [
        'imported, then scored and reopened',
        await importedThenReopenedGame(),
        1
      ]
    ]
    for (const [name, stored, replays] of games) {
      let calls = 0
      const { initial, boxes } = withReplays(
        real =>
          (...args) => {
            calls++
            return real(...args)
          },
        () => historicalStatistics(game, stored)
      )
      expect(calls, name).equals(replays)
      expect(boxes.length, name).above(8)
      expect(
        { initial, boxes: boxes.map(({ at, ...step }) => step) },
        name
      ).deep.equals(stepByStep(stored))
    }
  })
  it('walks a state’s plays once for all of its documents (U8)', async () => {
    const stored = await importedThenReopenedGame()
    const walked: Array<{ steps: number; plays: number }> = []
    withReplays(
      real => (game, context, onAction, beforeAction) =>
        real(
          game,
          context,
          (state, ...rest) => {
            const before = PlayFolder.steps
            onAction?.(state, ...rest)
            walked.push({
              steps: PlayFolder.steps - before,
              plays: state.liveData.plays.allPlays.length
            })
          },
          beforeAction
        ),
      () => historicalStatistics(game, stored)
    )
    expect(walked.length).above(20)
    expect(walked.at(-1)?.steps).above(8)
    for (const [step, { steps, plays }] of walked.entries())
      expect(steps, `step ${step}`).at.most(plays + 1)
  })
  it('never substitutes native-only totals for an incomplete imported prefix', async () => {
    const stored = await importedThenScoredGame()
    delete stored.plays[0].matchup
    const statistics = historicalStatistics(game, stored)
    const native = statistics.boxes.filter(step => step.position !== null)
    expect(native.length).greaterThan(0)
    expect(
      native.every(
        step =>
          step.box === null && step.message?.includes('incomplete') === true
      )
    ).equals(true)
  })
  it('reports incomplete details and excludes a reopened imported play', () => {
    const broken = structuredClone(imported.plays[0])
    delete broken.matchup
    expect(importedStatistics(game, [broken])).deep.equals({
      box: null,
      message: 'Player statistics are incomplete in the recorded plays.'
    })
    const current = imported.plays[0] as unknown as NonNullable<
      Parameters<typeof historicalStatistics>[1]['currentPlay']
    >
    expect(
      historicalStatistics(game, {
        plays: [imported.plays[0]],
        currentPlay: current
      }).boxes
    ).deep.equals([])
    expect(
      historicalStatistics(game, { plays: [], currentPlay: null })
    ).deep.equals({ initial: null, boxes: [] })
  })
  it('uses monotonic fallbacks and preserves the last step at window boundaries', () => {
    const plays = structuredClone(imported.plays.slice(0, 3))
    plays.forEach(play => {
      delete play.about.startTime
      delete play.about.endTime
    })
    const stats = historicalStatistics(
      { ...game, startAt: '2026-01-01T00:00:00Z' },
      { plays, currentPlay: null }
    )
    expect(new Set(stats.boxes.map(step => step.at)).size).equals(1)
    const steps = [{ at: 1 }, { at: 2 }, { at: 3 }]
    expect(statisticsWindow(steps, { fromMs: 2, toMs: 3 })).deep.equals([
      { at: 2 },
      { at: 3 }
    ])
    expect(statisticsWindow(steps, { at: 0 })).deep.equals([])
    expect(statisticsWindow(steps, { toMs: 2 })).deep.equals([
      { at: 1 },
      { at: 2 }
    ])
  })
  it('validates explicit playback bounds and preserves default totals', () => {
    expect(statisticsQuery({})).equals(null)
    expect(statisticsQuery({ view: 'playback', at: '0' })).deep.equals({
      at: 0,
      fromMs: undefined,
      toMs: undefined
    })
    for (const query of [
      { at: '1' },
      { view: 'final' },
      { view: ['playback'] },
      { view: 'playback', at: 'NaN' },
      { view: 'playback', from: ['1', '2'] },
      { view: 'playback', at: '-1' },
      { view: 'playback', at: '1.5' },
      { view: 'playback', at: '1', from: '0' },
      { view: 'playback', from: '2', to: '1' },
      { view: 'playback', at: '999999999999999999999' }
    ])
      expect(() => statisticsQuery(query)).to.throw()
  })
})
