import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { GumboPlay } from '../../common/gumboPlay'
import type { ScoringAction } from '../../common/scoring/actions'
import { FINAL_INDEX } from '../../common/scoring/document'
import endHalfSteals from '../../common/scoring/fixtures/endHalfSteals.game.json'
import thirdOutChoice from '../../common/scoring/fixtures/thirdOutChoice.games.json'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import { foldPlay, recordOf, replayPlays } from '../../common/scoring/gumbo'
import {
  type GameState,
  type GameTeam,
  setupOf,
  type Side
} from '../../common/scoring/state'
import { stealsThenEndHalf, TEAMS } from '../../test/scoringGames'
import { gameStatLines } from './gumboStats'

/**
 * Scored games, anonymized, replayed through the engine as a rescore does,
 * then built into stat lines as the stats builder builds them.
 *
 * `thirdOutChoice.games.json` holds two games with fielder's choices whose
 * putout made the third out, one where the putout was the only call and one
 * where another runner was called safe first. Their stored plays carry the
 * batter's row the engine now files, added by hand.
 *
 * `endHalfSteals.game.json` holds a game whose scorer recorded a strike, a
 * steal of home and a steal of second in the bottom of the first, then ended
 * the half with an older End half that does not keep the at-bat: replayed,
 * the steals' rows are dropped and the run stays on the home total.
 */

interface Fixture {
  teams: Record<Side, GameTeam>
  stored: { plays: GumboPlay[]; currentPlay: null }
}
const fixtures = thirdOutChoice as unknown as {
  teams: Record<Side, GameTeam>
  games: Array<{ stored: Fixture['stored'] }>
}
const games: Fixture[] = fixtures.games.map(game => ({
  teams: fixtures.teams,
  stored: game.stored
}))

/** The fields of a stored runner row these tests read. */
interface Row {
  movement: {
    start?: string | null
    end?: string | null
    isOut?: boolean
    outNumber?: number | null
  }
  details: {
    runner?: { id?: number }
    movementReason?: string | null
  }
}
const rowsOf = (play: GumboPlay): Row[] =>
  (play.runners ?? []) as unknown as Row[]
const batterOf = (play: GumboPlay): number | undefined =>
  (play.matchup as { batter?: { id?: number } } | undefined)?.batter?.id

function replayed(fixture: Fixture): GameState {
  const first = recordOf(fixture.stored.plays[0], fixture.teams)
  const result = replayPlays(fixture.stored, {
    gamePk: 'g1',
    teams: fixture.teams,
    setup: first!.setupBefore,
    rules: BASEBALL_GAME_RULES
  })
  expect(result.problems).deep.equals([])
  return result.state
}

/** The replayed game's completed plays, as the server stores them. */
function folded(fixture: Fixture, state: GameState): GumboPlay[] {
  const stored = new Map(
    fixture.stored.plays.map(play => [play.about.atBatIndex, play])
  )
  return state.liveData.plays.allPlays.map(play => {
    const record = recordOf(stored.get(play.about.atBatIndex), fixture.teams)
    return foldPlay(state, play, {
      setupBefore: record!.setupBefore,
      actions: record!.actions
    })
  })
}

/** A stored play that is a fielder's choice whose putout made the third out. */
function endsHalfOnChoice(play: GumboPlay): boolean {
  const actions = recordOf(play, fixtures.teams)?.actions ?? []
  return (
    actions.some(
      action =>
        action.type === 'result' && action.eventType === 'fielders_choice'
    ) &&
    rowsOf(play).some(
      row => row.movement.isOut === true && row.movement.outNumber === 3
    )
  )
}

function batterRow(play: GumboPlay): Row | undefined {
  return rowsOf(play).find(
    row =>
      row.details.runner?.id === batterOf(play) &&
      row.movement.start == null &&
      row.movement.isOut !== true
  )
}
const shape = (row: Row | undefined): unknown[] => [
  row?.details.runner?.id,
  row?.movement.start,
  row?.movement.end,
  row?.details.movementReason
]

/** Each half's runner rows that score add up to the runs its plays score. */
function expectHalvesScoreTheirRuns(plays: GumboPlay[]): void {
  const halves = new Map<string, { rows: number; score: number }>()
  let before = { away: 0, home: 0 }
  for (const play of plays) {
    const side = play.about.halfInning === 'top' ? 'away' : 'home'
    const key = `${play.about.inning} ${play.about.halfInning}`
    const half = halves.get(key) ?? { rows: 0, score: 0 }
    half.rows += rowsOf(play).filter(
      row => row.movement.isOut !== true && row.movement.end === 'score'
    ).length
    const after = {
      away: play.result.awayScore ?? before.away,
      home: play.result.homeScore ?? before.home
    }
    half.score += after[side] - before[side]
    before = after
    halves.set(key, half)
  }
  for (const [key, half] of halves) expect(half.rows, key).equals(half.score)
}

/** The players the fixture's setups name, as the stats builder knows them. */
function knownIn(fixture: Fixture): Set<number> {
  return new Set(
    fixture.stored.plays.flatMap(play =>
      Object.keys(recordOf(play, fixture.teams)?.setupBefore.players ?? {}).map(
        Number
      )
    )
  )
}

describe("scored games with a third-out fielder's choice", function () {
  it('holds the two games and their three third-out choices', function () {
    expect(games).length(2)
    expect(
      games.map(game => game.stored.plays.filter(endsHalfOnChoice).length)
    ).deep.equals([1, 2])
  })

  games.forEach((fixture, index) => {
    describe(`game ${index + 1}`, function () {
      it('F1 replays with no problems', function () {
        const state = replayed(fixture)
        expect(state.liveData.plays.allPlays.length).equals(
          fixture.stored.plays.filter(
            play => play.about.atBatIndex !== FINAL_INDEX
          ).length
        )
      })

      it("F2 files each third-out choice's batter row as it was repaired", function () {
        const plays = folded(fixture, replayed(fixture))
        const byIndex = new Map(
          plays.map(play => [play.about.atBatIndex, play])
        )
        const choices = fixture.stored.plays.filter(endsHalfOnChoice)
        expect(choices).length.greaterThan(0)
        for (const stored of choices) {
          const repaired = batterRow(stored)
          expect(repaired, 'the stored repair').not.equal(undefined)
          const play = byIndex.get(stored.about.atBatIndex)!
          expect(shape(batterRow(play))).deep.equals(shape(repaired))
        }
      })

      it('F3 builds stat lines, each half scoring the runs its rows score', function () {
        const plays = folded(fixture, replayed(fixture))
        const known = knownIn(fixture)
        const result = gameStatLines(
          plays,
          {
            awayTeamId: fixture.teams.away.id,
            homeTeamId: fixture.teams.home.id
          },
          known
        )
        expect(result.kind, JSON.stringify(result)).equals('lines')
        expectHalvesScoreTheirRuns(plays)
      })
    })
  })
})

const endHalfGame: Fixture = endHalfSteals as unknown as Fixture

/** A stored play's end of the half that does not keep the at-bat. */
const isOlderEndHalf = (action: ScoringAction): boolean =>
  action.type === 'gameFlow' &&
  action.kind === 'endHalf' &&
  !('keepAtBat' in action && action.keepAtBat === true)

/**
 * The fixture with the end of the bottom of the first marked to keep the
 * at-bat, as the scoring screen's End half now sends it. It is stored on
 * the top of the second's first play, the one end of the half there.
 */
function keepingTheAtBat(fixture: Fixture): Fixture {
  const first = fixture.stored.plays.find(
    play => play.about.inning === 2 && play.about.halfInning === 'top'
  )
  const plays = fixture.stored.plays.map(play => {
    if (play !== first) return play
    const ts = play.teamStation as { actions: ScoringAction[] }
    const ends = ts.actions.flatMap((action, i) =>
      isOlderEndHalf(action) ? [i] : []
    )
    expect(ends, 'the end of the half').length(1)
    return {
      ...play,
      teamStation: {
        ...ts,
        actions: ts.actions.map((action, i) =>
          i === ends[0]
            ? { type: 'gameFlow', kind: 'endHalf', keepAtBat: true }
            : action
        )
      }
    }
  })
  return { ...fixture, stored: { ...fixture.stored, plays } }
}

/**
 * The replayed game's plays as the server stores them. A kept at-bat adds a
 * play the stored game lacks, so each takes the setup of the stored play at
 * or before its index.
 */
function foldedAll(fixture: Fixture, state: GameState): GumboPlay[] {
  const records = fixture.stored.plays
    .filter(play => play.about.atBatIndex !== FINAL_INDEX)
    .map(play => ({
      index: play.about.atBatIndex,
      record: recordOf(play, fixture.teams)!
    }))
  return state.liveData.plays.allPlays.map(play => {
    const record = records.findLast(
      ({ index }) => index <= play.about.atBatIndex
    )!.record
    return foldPlay(state, play, {
      setupBefore: record.setupBefore,
      actions: []
    })
  })
}

describe('a scored game whose half was ended after a steal of home', function () {
  it('F4 with its end of the half keeping the at-bat, files the steals and scores every run on a play', function () {
    const fixture = keepingTheAtBat(endHalfGame)
    const state = replayed(fixture)
    const plays = foldedAll(fixture, state)
    // The bottom of the first gains the running play with both steals.
    const firstBottom = plays.filter(
      play => play.about.inning === 1 && play.about.halfInning === 'bottom'
    )
    const running = firstBottom.at(-1)!
    expect(
      rowsOf(running).map(row => [row.movement.start, row.movement.end])
    ).deep.equals([
      ['3B', 'score'],
      ['1B', '2B']
    ])
    expectHalvesScoreTheirRuns(plays)
    const result = gameStatLines(
      plays,
      { awayTeamId: fixture.teams.away.id, homeTeamId: fixture.teams.home.id },
      knownIn(fixture)
    )
    expect(result.kind, JSON.stringify(result)).equals('lines')
  })

  it('F5 as stored, replays to its stored plays unchanged', function () {
    const state = replayed(endHalfGame)
    const plays = folded(endHalfGame, state)
    const stored = endHalfGame.stored.plays.filter(
      play => play.about.atBatIndex !== FINAL_INDEX
    )
    const view = (play: GumboPlay): unknown => ({
      index: play.about.atBatIndex,
      half: [play.about.inning, play.about.halfInning],
      event: play.result.eventType,
      score: [play.result.awayScore, play.result.homeScore],
      rows: rowsOf(play).map(shape)
    })
    expect(plays.map(view)).deep.equals(stored.map(view))
  })
})

describe('a game scored after a steal of home and End half', function () {
  it('H2 builds stat lines', function () {
    const state = stealsThenEndHalf()
    const setupBefore = setupOf(state)
    const plays = state.liveData.plays.allPlays.map(play =>
      foldPlay(state, play, { setupBefore, actions: [] })
    )
    expectHalvesScoreTheirRuns(plays)
    const result = gameStatLines(
      plays,
      { awayTeamId: TEAMS.away.id, homeTeamId: TEAMS.home.id },
      new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
    )
    expect(result.kind, JSON.stringify(result)).equals('lines')
  })
})
