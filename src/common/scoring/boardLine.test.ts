import { expect } from 'chai'
import { describe, it } from 'mocha'

import { replayActions, replayContext } from '../../test/replayGameFixture'
import {
  after,
  closed,
  game,
  single,
  strikeout,
  walk
} from '../../test/scoringGames'
import type { GumboPlay } from '../gumboPlay'
import { replayBoxScore } from '../replay/replayBoxScore'
import type { ScoringAction } from './actions'
import { boardLineOf, boardLineOfPlays, ZERO_LINE } from './boardLine'
import { replayPlays } from './gumbo'
import { fieldingSide } from './lineup'
import { carriedScore } from './reopenEffect'
import type { GameState } from './state'

const swing: ScoringAction = { type: 'ballInPlay', contact: 'swing' }
function homeRun(state: GameState): GameState {
  return closed(after(state, swing, { type: 'result', eventType: 'home_run' }))
}
function reachOnError(state: GameState): GameState {
  const reached = after(state, swing, {
    type: 'result',
    eventType: 'field_error'
  })
  const shortstop =
    reached.liveData.boxscore.teams[fieldingSide(reached)].defense.SS!
  return closed(
    after(reached, {
      type: 'fieldingPlay',
      fielders: [shortstop],
      error: shortstop
    })
  )
}
function threeOuts(state: GameState): GameState {
  return strikeout(strikeout(strikeout(state)))
}

describe('the line score at a moment of the game (U1)', function () {
  it('starts with the visitors batting in the first and nobody scored', function () {
    expect(boardLineOf(game())).deep.equals({
      away: { innings: [0], r: 0, h: 0, e: 0 },
      home: { innings: [null], r: 0, h: 0, e: 0 }
    })
    expect(ZERO_LINE.away.innings).deep.equals([])
  })

  it('counts the half in progress from the runs so far', function () {
    let state = homeRun(game())
    state = single(state)
    expect(boardLineOf(state).away).deep.equals({
      innings: [1],
      r: 1,
      h: 2,
      e: 0
    })
    expect(boardLineOf(state).home.innings).deep.equals([null])
  })

  it('closes a half with its last play and opens the next', function () {
    let state = threeOuts(homeRun(game()))
    expect(boardLineOf(state)).deep.equals({
      away: { innings: [1], r: 1, h: 1, e: 0 },
      home: { innings: [0], r: 0, h: 0, e: 0 }
    })
    state = threeOuts(homeRun(homeRun(state)))
    expect(boardLineOf(state)).deep.equals({
      away: { innings: [1, 0], r: 1, h: 1, e: 0 },
      home: { innings: [2, null], r: 2, h: 2, e: 0 }
    })
  })

  it('charges an error to the side in the field', function () {
    const state = reachOnError(game())
    const line = boardLineOf(state)
    expect(line.away.e).equals(0)
    expect(line.home.e).equals(1)
    expect(line.away.h).equals(0)
  })

  it('scores a run forced home in the half it came in', function () {
    let state = walk(walk(walk(walk(game()))))
    expect(boardLineOf(state).away).deep.equals({
      innings: [1],
      r: 1,
      h: 0,
      e: 0
    })
    state = threeOuts(state)
    expect(boardLineOf(state).away.innings).deep.equals([1])
  })

  it('runs into extra innings, and leaves out the inning a finished game never played', function () {
    let state = game()
    for (let inning = 1; inning <= 9; inning++)
      state = threeOuts(threeOuts(state))
    expect(boardLineOf(state).away.innings).deep.equals([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0
    ])
    state = threeOuts(homeRun(state))
    state = threeOuts(state)
    // Visitors ahead after ten: the scorer ends it, and the eleventh nobody
    // batted in is not shown.
    state = after(state, { type: 'gameFlow', kind: 'endGame' })
    const line = boardLineOf(state)
    expect(state.final).equals(true)
    expect(line.away.innings).deep.equals([0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
    expect(line.home.innings).deep.equals([0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(line.away.r).equals(1)
  })

  describe('of a game reopened with its score', function () {
    const reopened = (
      runs: { away: number[]; home: number[] } | null,
      awayScore: number,
      homeScore: number
    ): GameState => {
      const { state } = replayPlays(
        {
          plays: carriedScore({
            linescore:
              runs == null
                ? null
                : { away: { runs: runs.away }, home: { runs: runs.home } },
            awayScore,
            homeScore
          }),
          currentPlay: null
        },
        replayContext()
      )
      const lineups = replayActions().filter(({ type }) => type === 'lineup')
      return after(state, ...lineups.slice(0, 2))
    }
    const moved = (
      state: GameState,
      inning: number,
      top: boolean
    ): GameState => {
      const { away, home } = state.liveData.boxscore.teams
      const [batting, fielding] = top ? [away, home] : [home, away]
      return after(state, {
        type: 'gameFlow',
        kind: 'override',
        inning,
        top,
        batter: batting.battingOrder[0],
        pitcher: fielding.defense.P ?? undefined
      })
    }

    it('has each run in the inning the Replay has it in, whatever inning the game is corrected to', function () {
      const games = [
        reopened({ away: [1, 0, 2, 0], home: [3, 0, 0, 4] }, 3, 7),
        reopened(null, 2, 6)
      ]
      for (const opened of games)
        for (let inning = 1; inning <= 6; inning++)
          for (const top of [true, false]) {
            let state = moved(opened, inning, top)
            for (let half = 0; half < 3; half++) {
              for (const step of [homeRun, strikeout, strikeout, strikeout]) {
                state = step(state)
                const line = boardLineOf(state)
                const box = replayBoxScore(state)
                for (const side of ['away', 'home'] as const) {
                  const what = `${side}, to ${top ? 'top' : 'bottom'} ${inning}, half ${half}`
                  const { innings, r } = line[side]
                  expect(r, what).equals(box[side].runs)
                  // A side with no half yet has nowhere to show its runs.
                  if (innings.some(runs => runs != null))
                    expect(
                      innings.reduce<number>(
                        (sum, runs) => sum + (runs ?? 0),
                        0
                      ),
                      what
                    ).equals(r)
                  // A half that went by unplayed is 0 here, blank there,
                  // which stops at the inning being played.
                  const shown = box[side].innings
                  expect(
                    innings.slice(0, shown.length).map(runs => runs ?? 0),
                    what
                  ).deep.equals(shown.map(runs => runs ?? 0))
                }
              }
            }
          }
    })
  })

  it('reads imported plays inning by inning, with a half nobody played', function () {
    const play = (
      index: number,
      inning: number,
      half: 'top' | 'bottom',
      away: number,
      home: number,
      eventType = 'single'
    ): GumboPlay =>
      ({
        about: { atBatIndex: index, inning, halfInning: half },
        result: { eventType, awayScore: away, homeScore: home },
        count: { outs: 3 }
      }) as unknown as GumboPlay
    const line = boardLineOfPlays([
      play(0, 1, 'top', 2, 0, 'home_run'),
      play(1, 1, 'bottom', 2, 1),
      play(2, 2, 'top', 2, 1, 'field_error'),
      play(3, 3, 'top', 3, 1)
    ])
    expect(line.away.innings).deep.equals([2, 0, 1])
    expect(line.home.innings).deep.equals([1, null, null])
    expect(line.away.r).equals(3)
    expect(line.home.r).equals(1)
    expect(line.away.h).equals(2)
    expect(line.home.e).equals(1)
  })
})
