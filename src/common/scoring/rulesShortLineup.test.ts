import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  projectScoringGame,
  scoringIdsIn
} from '../../server/scoring/projection'
import { expandedGameStatLines } from '../../server/stats/expandedStats'
import {
  after,
  ball,
  bases,
  close,
  endHalf,
  F,
  game,
  strike
} from '../../test/scoringGames'
import { asSaveLineupsBody } from '../api'
import { rulesForGame } from '../gameRules/forGame'
import { PRESETS } from '../gameRules/presets'
import type { GameRules } from '../gameRules/types'
import { gumboViolations } from '../gumbo/validate'
import { replayBoxScore } from '../replay/replayBoxScore'
import { promptContext, type ScoringAction } from './actions'
import {
  applyAction,
  untouchedAutomaticRunner,
  withAutomaticOutsTaken
} from './apply'
import { extraInningRunnerOf, runAheadReached } from './gameLength'
import { rulesOf } from './gameRules'
import {
  foldCurrentPlay,
  foldPlay,
  recordOf,
  replayPlays,
  type Segment,
  type SegmentedPlay,
  segmentsAfter
} from './gumbo'
import { leftOnBase } from './linescore'
import {
  battingSide,
  emptySpotRefusal,
  placesTaken,
  validateRoster,
  withEmptySpots
} from './lineup'
import {
  asLineup,
  firstBatterOf,
  lineupHistory,
  lineupOf,
  reconcileShownLineup,
  sameArrangement
} from './lineupHistory'
import { priorRunners, returnPriorRunner } from './priorRunner'
import {
  battingLineupKey,
  currentSetupError,
  tiebreakerSetupError
} from './rules'
import { upcoming } from './session'
import { withSideLineup } from './startingSetup'
import {
  asGameSetup,
  asGameState,
  copyGame,
  copyState,
  EMPTY_SPOT,
  type GamePlay,
  type GameSetup,
  type GameState,
  lineupsOf,
  setupOf
} from './state'

/**
 * Short lineups: a batting order may hold empty spots, each of which takes an
 * automatic out when it comes up.
 */
const rulesFor = (
  change: Partial<GameRules> = {}
): ReturnType<typeof rulesForGame> => {
  const side = {
    presetId: 'baseball' as const,
    rules: {
      ...PRESETS.baseball.rules,
      shortLineup: 'automaticOut' as const,
      ...change
    }
  }
  return rulesForGame({ homeRules: side, awayRules: side })
}

/** A game whose visitors bat `order`, before its first pitch. */
function withOrder(
  order: number[],
  change: Partial<GameRules> = {}
): GameState {
  const state = game()
  state.gameData.rules = rulesFor(change)
  return after(state, {
    type: 'lineup',
    kind: 'battingOrder',
    side: 'away',
    order
  })
}
const E = EMPTY_SPOT
const vacate = (player: number): ScoringAction => ({
  type: 'lineup',
  kind: 'vacate',
  side: 'away',
  player
})
const arrives = (player: number): ScoringAction => ({
  type: 'lineup',
  kind: 'addPlayer',
  side: 'away',
  player,
  name: 'Mookie Betts',
  jersey: '50'
})
const single: ScoringAction[] = [
  { type: 'ballInPlay', contact: 'swing', fielder: F.CF },
  { type: 'result', eventType: 'single' }
]
const strikeout: ScoringAction[] = [strike, strike, strike]
const types = (state: GameState): string[] =>
  state.liveData.plays.allPlays.map(play => play.result.eventType)
const order = (state: GameState): number[] =>
  state.liveData.boxscore.teams.away.battingOrder
const batter = (state: GameState): number | undefined =>
  state.liveData.plays.currentPlay?.matchup.batter.id
const outs = (state: GameState): number => state.liveData.linescore.outs
const automatic = (state: GameState): GamePlay =>
  state.liveData.plays.allPlays.find(
    play => play.result.eventType === 'ts_automatic_out'
  )!

/** Scores `log` as a session does, and stores and reads back what it made. */
function saved(
  start: GameState,
  log: ScoringAction[]
): {
  state: GameState
  setup: GameSetup
  plays: Array<ReturnType<typeof foldPlay>>
  segments: Segment[]
  again: ReturnType<typeof replayPlays>
} {
  const setup = setupOf(start)
  const context = {
    gamePk: 'gam_short',
    setup,
    teams: start.gameData.teams,
    rules: start.gameData.rules
  }
  let state = replayPlays({ plays: [], currentPlay: null }, context).state
  let current: Segment = { setupBefore: setup, actions: [] }
  let finished: readonly SegmentedPlay[] = []
  for (const action of log) {
    const applied = applyAction(copyGame(state), action)
    expect(applied.problems).deep.equals([])
    const split = segmentsAfter(finished, state, action, applied, current)
    finished = split.completed
    current = split.current
    state = applied.state
  }
  const plays = finished.map(({ play, segment }) =>
    foldPlay(state, play, segment)
  )
  const again = replayPlays(
    {
      plays,
      currentPlay: foldCurrentPlay(
        state,
        state.liveData.plays.currentPlay,
        current
      )
    },
    context
  )
  return {
    state,
    setup,
    plays,
    segments: [...finished.map(item => item.segment), current],
    again
  }
}

describe('a lineup short of a full one', function () {
  it('accepts nine for ten with one empty spot at the end', function () {
    const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9]
    const { rules } = rulesFor({ fullLineup: 10 })
    expect(withEmptySpots(nine, rules)).deep.equals([...nine, E])
    expect(withEmptySpots(nine.slice(0, 8), rules)).deep.equals([
      ...nine.slice(0, 8),
      E,
      E
    ])
    expect(withEmptySpots([...nine, E], rules)).deep.equals([...nine, E])
    expect(withEmptySpots([], rules)).deep.equals([])
  })

  it('bats who is present where the rules take no automatic out', function () {
    const { rules } = rulesFor({ shortLineup: 'batPresent', fullLineup: 10 })
    expect(withEmptySpots([1, 2, 3], rules)).deep.equals([1, 2, 3])
    const state = game()
    const refused = applyAction(state, {
      type: 'lineup',
      kind: 'battingOrder',
      side: 'away',
      order: [1, 2, E]
    })
    expect(refused.problems[0].message).includes('cannot leave a spot empty')
    expect(applyAction(state, vacate(9)).problems).to.have.length(1)
    expect(
      emptySpotRefusal(
        setupOf(state).sides,
        state.gameData.teams,
        rulesOf(state)
      )
    ).equals(undefined)
  })

  it('asks for the acceptance the full lineup of the rules calls for', function () {
    const nine = withOrder([1, 2, 3, 4, 5, 6, 7, 8, 9], { fullLineup: 10 })
    expect(currentSetupError(nine, null)).includes('Accept the current')
    expect(currentSetupError(nine, battingLineupKey(nine))).equals(undefined)
    const filled = withOrder([1, 2, 3, 4, 5, 6, 7, 8, 9, E], { fullLineup: 10 })
    expect(currentSetupError(filled, null)).equals(undefined)
  })

  it('holds several empty spots, but never only those', function () {
    const state = withOrder([1, E, 3, E, 5])
    expect(validateRoster(state)).equals(undefined)
    state.liveData.boxscore.teams.away.battingOrder = [E, E]
    expect(validateRoster(state)).includes('needs a lineup')
    expect(validateRoster(state, true)).includes('needs a lineup')
  })
})

describe('an empty spot that comes up', function () {
  it('takes an out with no batter, no runner and no putout, and the next man bats', function () {
    const state = after(withOrder([1, E, 3, 4]), ...single, close)
    expect(types(state)).deep.equals(['single', 'ts_automatic_out'])
    const out = automatic(state)
    expect(out.matchup.batter).deep.equals({ id: 0, fullName: '' })
    expect(out.runners).deep.equals([])
    expect(out.count.outs).equals(1)
    expect(outs(state)).equals(1)
    expect(batter(state)).equals(3)
    expect(bases(state)).deep.equals([1, null, null])
    expect(state.liveData.linescore.errorlessOuts?.team).equals(1)
  })

  it('is out before the next pitch when that pitch closes the play before it', function () {
    const state = after(withOrder([1, E, 3, 4]), ...strikeout, ball)
    expect(types(state)).deep.equals(['strikeout', 'ts_automatic_out'])
    expect(outs(state)).equals(2)
    expect(batter(state)).equals(3)
    expect(state.liveData.linescore.balls).equals(1)
  })

  it('makes the third out, and the other side bats', function () {
    const state = after(
      withOrder([1, 2, E, 4]),
      ...strikeout,
      ...strikeout,
      close
    )
    expect(types(state)).deep.equals([
      'strikeout',
      'strikeout',
      'ts_automatic_out'
    ])
    expect(battingSide(state)).equals('home')
    expect(outs(state)).equals(0)
    // The man after the spot leads off next time.
    expect(state.liveData.boxscore.teams.away.battingIndex).equals(3)
  })

  it('takes one after another', function () {
    const state = after(withOrder([1, E, E, 4]), ...single, close)
    expect(outs(state)).equals(2)
    expect(batter(state)).equals(4)
  })

  it('waits for the first pitch when it leads off the game', function () {
    const waiting = withOrder([E, 2, 3])
    expect(types(waiting)).deep.equals([])
    expect(waiting.liveData.plays.currentPlay).equals(null)
    const state = after(waiting, ball)
    expect(types(state)).deep.equals(['ts_automatic_out'])
    expect(batter(state)).equals(2)
    expect(state.liveData.linescore.balls).equals(1)
  })

  it('files nothing when the game ends as its turn comes', function () {
    const state = after(withOrder([1, E, 3]), ...strikeout, {
      type: 'gameFlow',
      kind: 'endGame'
    })
    expect(types(state)).deep.equals(['strikeout'])
  })

  it('has the extra-inning runner on second first, never an empty spot himself', function () {
    const state = withOrder([1, 2, 3, E], {
      extraInningRunner: { fromInning: 1 }
    })
    const extra = after(state, endHalf, endHalf)
    expect(bases(extra)).deep.equals([null, 3, null])
    const leading = withOrder([1, 2, 3, E], {
      extraInningRunner: { fromInning: 1 }
    })
    leading.liveData.boxscore.teams.away.battingIndex = 3
    const led = after(leading, endHalf, endHalf)
    expect(types(led)).deep.equals(['ts_automatic_out'])
    expect(bases(led)).deep.equals([null, 3, null])
    expect(batter(led)).equals(1)
    expect(automatic(led).runners).to.have.length(1)
  })
})

describe('a batter who leaves with no substitute', function () {
  it('leaves his spot empty from his next turn, and his position', function () {
    const state = after(withOrder([1, 2, 3, 4]), ball, vacate(3))
    expect(order(state)).deep.equals([1, 2, E, 4])
    expect(batter(state)).equals(1)
    expect(
      Object.values(state.liveData.boxscore.teams.away.defense)
    ).not.includes(3)
    const later = after(state, ...single, close, ...single, close)
    expect(types(later)).deep.equals(['single', 'single', 'ts_automatic_out'])
    expect(batter(later)).equals(4)
  })

  it('finishes an at-bat under way, and stays on base', function () {
    const batting = after(withOrder([1, 2, 3, 4]), ball, vacate(1))
    expect(batter(batting)).equals(1)
    expect(types(batting)).deep.equals([])
    const on = after(batting, ...single, close)
    expect(types(on)).deep.equals(['single'])
    expect(bases(on)).deep.equals([1, null, null])
    expect(batter(on)).equals(2)
  })

  it('is out at once when he was due and had seen nothing', function () {
    const state = after(withOrder([1, 2, 3, 4]), ...single, close, vacate(2))
    expect(types(state)).deep.equals(['single', 'ts_automatic_out'])
    expect(batter(state)).equals(3)
  })

  it('must be in the order', function () {
    expect(
      applyAction(withOrder([1, 2, 3]), vacate(8)).problems
    ).to.have.length(1)
    expect(
      applyAction(withOrder([1, 2, 3]), {
        type: 'lineup',
        kind: 'vacate',
        side: 'away'
      }).problems
    ).to.have.length(1)
  })
})

describe('a late arrival', function () {
  it('takes the first empty spot, and bats when it comes up', function () {
    const state = after(withOrder([1, E, 3, E]), ball, arrives(40))
    expect(order(state)).deep.equals([1, 40, 3, E])
    const next = after(state, ...single, close)
    expect(types(next)).deep.equals(['single'])
    expect(batter(next)).equals(40)
    // Without an empty spot he only joins the bench.
    const full = after(withOrder([1, 2, 3]), arrives(40))
    expect(order(full)).deep.equals([1, 2, 3])
  })
})

describe('the places of an order with empty spots', function () {
  it('reads each empty spot as a place of its own', function () {
    const places = (before: number[], now: number[]): unknown => {
      const read = placesTaken(before, now, { due: before[0] })
      return 'error' in read ? read.error : [[...read.takers], read.order]
    }
    expect(places([1, E, 3, E], [1, 2, 3, E])).deep.equals([[], [1, 2, 3, E]])
    expect(places([1, 2, 3], [1, E, 3])).deep.equals([[], [1, E, 3]])
    expect(places([1, 2], [1, 4, E])).deep.equals([[[2, 4]], [1, 4, E]])
    expect(places([1, 2, E], [1, 4])).deep.equals([[[2, 4]], [1, 4]])
    expect(places([E, 2, E], [2, E, E])).deep.equals([[], [2, E, E]])
  })

  it('keeps the due spot due when it is filled or stays empty', function () {
    const state = withOrder([1, 2, 3, E])
    state.liveData.boxscore.teams.away.battingIndex = 3
    const swapped = after(state, {
      type: 'lineup',
      kind: 'battingOrder',
      side: 'home',
      order: [10, 11, 12]
    })
    expect(order(swapped)).deep.equals([1, 2, 3, E])
  })
})

describe('a stored game with empty spots', function () {
  const log: ScoringAction[] = [
    ball,
    ...single,
    ball,
    ...single,
    close,
    vacate(4),
    ...strikeout,
    ball,
    { type: 'gameFlow', kind: 'endHalf', keepAtBat: true },
    ...strikeout,
    close,
    arrives(40),
    ball
  ]

  it('is stored with an out nobody made, and replays to the same game', function () {
    const start = withOrder([1, E, 3, 4, 5, 6])
    const { state, plays, segments, again } = saved(start, log)
    const out = plays.find(
      play => play.result.eventType === 'ts_automatic_out'
    )!
    for (const doc of plays) expect(gumboViolations(doc)).deep.equals([])
    expect(out.result.isOut).equals(true)
    expect(out.about.hasOut).equals(true)
    expect(out.runners).deep.equals([])
    expect(out.matchup?.batter?.id).equals(undefined)
    expect(segments.flatMap(segment => segment.actions)).deep.equals(log)
    expect(again.problems).deep.equals([])
    expect(again.state.liveData).deep.equals(state.liveData)
    // A pitch that came after the automatic out is the next batter's.
    plays.forEach((play, index) => {
      if (play.result.eventType === 'ts_automatic_out')
        expect(
          segments[index].actions.filter(action => action.type === 'pitch')
        ).deep.equals([])
    })
  })

  it('goes on in order when only its plays are read', function () {
    const start = withOrder([1, E, 3, 4, 5, 6])
    const { plays, setup } = saved(start, [...single, close])
    const bare = plays.map(({ teamStation, ...play }) => play)
    const read = replayPlays(
      { plays: bare, currentPlay: null },
      {
        gamePk: 'gam_short',
        setup,
        teams: start.gameData.teams,
        rules: start.gameData.rules
      }
    )
    expect(outs(read.state)).equals(1)
    expect(read.state.liveData.boxscore.teams.away.battingIndex).equals(2)
  })

  it('shows its empty spots in the lineup history and the box score', function () {
    const start = withOrder([1, E, 3, 4, 5, 6])
    const { state, plays, setup } = saved(start, log)
    const sides = lineupHistory(
      { plays, currentPlay: null },
      {
        gamePk: 'gam_short',
        setup,
        teams: start.gameData.teams,
        rules: start.gameData.rules
      }
    )
    expect(sides.away.start!.batters[1]).deep.equals({
      gumboId: null,
      name: '',
      jersey: '',
      empty: true
    })
    const box = replayBoxScore(after(state, vacate(5)))
    // Whoever left a spot empty keeps his line, and the spot adds none.
    expect(box.away.batting.map(row => row.id)).includes.members([1, 40, 4, 5])
    expect(box.away.batting.every(row => row.id > 0)).equals(true)
  })
})

describe('the readers of an order with empty spots', function () {
  it('cleans one in an order, and nowhere else', function () {
    const setup = setupOf(withOrder([1, E, 3, E]))
    expect(asGameSetup(copyState(setup)).sides.away.battingOrder).deep.equals([
      1,
      E,
      3,
      E
    ])
    const player = copyState(setup)
    player.sides.away.players.push(E)
    expect(() => asGameSetup(player)).to.throw()
    const fielder = copyState(setup)
    fielder.sides.away.defense.C = E
    expect(() => asGameSetup(fielder)).to.throw()
    expect(order(asGameState(copyState(withOrder([1, E]))))).deep.equals([1, E])
  })

  it('takes one as -1 in a lineup save', function () {
    const body = {
      side: 'away',
      base: '',
      players: [{ gumboId: 1, fullName: 'Mookie Betts', jersey: '50' }],
      battingOrder: [0, E],
      defense: {}
    }
    expect(asSaveLineupsBody(body).battingOrder).deep.equals([0, E])
    expect(() =>
      asSaveLineupsBody({ ...body, battingOrder: [0, -2] })
    ).to.throw()
    expect(() => asSaveLineupsBody({ ...body, defense: { P: E } })).to.throw()
  })

  it('reads one back from a stored lineup', function () {
    const state = withOrder([1, E, 3])
    const lineup = asLineup(
      copyState(lineupOf(lineupsOf(state), 'away', state.gameData.players))
    )
    expect(lineup.batters.map(person => person.empty)).deep.equals([
      undefined,
      true,
      undefined
    ])
    expect(lineup.batters[0]).not.have.property('empty')
    expect(order(withSideLineup(state, 'away', lineup))).deep.equals([1, E, 3])
    const present = copyGame(state)
    present.gameData.rules = rulesFor({ shortLineup: 'batPresent' })
    expect(order(withSideLineup(present, 'away', lineup))).deep.equals([1, 3])
    expect(sameArrangement(lineup, copyState(lineup))).equals(true)
    const placeholder = copyState(lineup)
    delete placeholder.batters[1].empty
    expect(sameArrangement(lineup, placeholder)).equals(false)
  })

  it('keeps one in a roster replayed over the server’s, and adds no player for it', function () {
    const start = withOrder([1, 2, 3])
    const setup = setupOf(start)
    const blind: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup,
      unseen: ['away']
    }
    const held = after(start, blind)
    const shown = copyState(setup)
    shown.sides.away.battingOrder = [3, E, 1]
    const made = reconcileShownLineup(
      {
        type: 'lineup',
        kind: 'roster',
        setup: shown,
        confirmed: ['away'],
        shown: true
      },
      [blind],
      held
    )
    if (made?.type !== 'lineup' || made.setup == null) throw new Error('made')
    expect(made.setup.sides.away.battingOrder).deep.equals([3, E, 1])
    expect(made.setup.sides.away.players).not.includes(E)
    expect(order(after(held, made))).deep.equals([3, E, 1])
  })

  it('names the next batter past one', function () {
    const told = (order: number[]): string => promptContext(withOrder(order))
    expect(told([1, E, 3])).equals(told([1, 3, E]))
  })

  it('asks no account for one in the server projection', function () {
    const start = withOrder([1, E, 3, 4, 5, 6])
    const { plays, state } = saved(start, [...single, close, ball])
    const game = { plays, currentPlay: null }
    expect(scoringIdsIn(game)).not.includes(E)
    const asked: number[] = []
    const read = projectScoringGame(game, id => {
      asked.push(id)
      return id
    })
    expect(asked).not.includes(E)
    expect(
      recordOf(read.plays[0], start.gameData.teams)!.setupBefore.sides.away
        .battingOrder
    ).deep.equals([1, E, 3, 4, 5, 6])
    expect(order(state)).includes(E)
  })
})

describe('an empty spot due as a half opens', function () {
  const RUNNER = { extraInningRunner: { fromInning: 1 } }
  const placed = (runner: number, base: '1B' | '2B'): ScoringAction => ({
    type: 'gameFlow',
    kind: 'placeRunner',
    runner,
    base
  })
  /** The visitors' second inning, their first due spot empty and out. */
  const opened = (change: Partial<GameRules> = {}): GameState => {
    const state = withOrder([1, 2, 3, E], change)
    state.liveData.boxscore.teams.away.battingIndex = 3
    return after(state, endHalf, endHalf)
  }

  it('still asks about a lead the run-ahead rule ends the game at', function () {
    const state = opened({ runAhead: [{ afterInning: 1, lead: 5 }] })
    expect(types(state)).deep.equals(['ts_automatic_out'])
    state.liveData.linescore.teams.away.runs = 5
    expect(runAheadReached(state)?.lead).equals(5)
    expect(runAheadReached(after(state, ball))).equals(null)
  })

  it('leaves the half open to a runner placed by hand', function () {
    const state = opened()
    expect(tiebreakerSetupError(state)).equals(undefined)
    expect(bases(after(state, placed(2, '1B')))).deep.equals([2, null, null])
    expect(tiebreakerSetupError(after(state, ball))).includes('before the half')
  })

  it('lets another man stand in for the automatic runner', function () {
    const state = opened(RUNNER)
    expect(untouchedAutomaticRunner(state)).equals(3)
    const other = after(state, placed(2, '2B'))
    expect(bases(other)).deep.equals([null, 2, null])
    expect(untouchedAutomaticRunner(other)).equals(2)
    expect(bases(after(state, placed(3, '1B')))).deep.equals([3, null, null])
    expect(untouchedAutomaticRunner(after(state, ball))).equals(null)
  })

  it('counts only the man who stood in as left on base', function () {
    const state = withOrder([1, 2, 3, 4, 5, E], RUNNER)
    state.liveData.boxscore.teams.away.battingIndex = 5
    const half = [endHalf, endHalf]
    const left = (...actions: ScoringAction[]): number | null =>
      leftOnBase(
        saved(state, [...half, ...actions, ...strikeout, close, ball, endHalf])
          .plays
      )
    expect(left()).equals(1)
    expect(left(placed(4, '2B'))).equals(1)
    expect(left(placed(4, '1B'))).equals(2)
    expect(left(placed(5, '1B'))).equals(1)
  })

  it('lets an override put another man in his place, charged as he was', function () {
    const state = withOrder([1, 2, 3], RUNNER)
    const extra = after(state, endHalf, endHalf)
    expect(bases(extra)).deep.equals([null, 3, null])
    const was = extra.liveData.linescore.offense
    const set = (runners: Array<number | null>): GameState =>
      after(extra, { type: 'gameFlow', kind: 'override', bases: runners })
    const other = set([null, 2, null])
    const { offense } = other.liveData.linescore
    expect(other.automaticRunner).deep.equals({ runner: 2 })
    expect(offense.reachedOnError?.second).equals(true)
    expect(offense.responsiblePitcher?.second).deep.equals(
      was.responsiblePitcher?.second
    )
    expect(set([null, 3, null]).automaticRunner).deep.equals({ runner: 3 })
    expect(set([3, null, null]).automaticRunner).equals(undefined)
  })

  it('gives the visitors no runner once the scheduled innings have a winner', function () {
    const rules = { ...RUNNER, scheduledInnings: 1 }
    const state = withOrder([1, 2, 3], rules)
    const over = after(state, endHalf)
    over.liveData.linescore.teams.home.runs = 1
    const decided = after(over, endHalf)
    expect(bases(decided)).deep.equals([null, null, null])
    expect(decided.automaticRunner).equals(undefined)
    expect(bases(after(state, endHalf, endHalf))).deep.equals([null, 3, null])
    // The home side bats with its runner whatever the visitors scored.
    decided.liveData.linescore.isTopInning = false
    expect(extraInningRunnerOf(decided)).not.equals(null)
  })
})

describe('a game that ends where an empty spot came up', function () {
  const endGame: ScoringAction = { type: 'gameFlow', kind: 'endGame' }

  it('takes back the outs of an inning nobody played', function () {
    const start = withOrder([1, 2, E, E, 5])
    const log = [...single, close, ...single, close]
    const played = after(start, ...log)
    expect(types(played).slice(-2)).deep.equals([
      'ts_automatic_out',
      'ts_automatic_out'
    ])
    const { state, plays, again } = saved(start, [...log, endGame])
    expect(state.final).equals(true)
    expect(types(state)).deep.equals(['single', 'single'])
    expect(outs(state)).equals(0)
    expect(state.liveData.boxscore.teams.away.battingIndex).equals(2)
    expect(plays).to.have.length(2)
    expect(again.problems).deep.equals([])
  })

  it('takes the automatic runner off with the out that opened the half', function () {
    const state = withOrder([1, 2, 3, E], {
      extraInningRunner: { fromInning: 1 }
    })
    state.liveData.boxscore.teams.away.battingIndex = 3
    const ended = after(state, endHalf, endHalf, endGame)
    expect(types(ended)).deep.equals([])
    expect(bases(ended)).deep.equals([null, null, null])
  })

  it('keeps the out that ended a half, and one a batter has followed', function () {
    const third = withOrder([1, 2, E, 4])
    const log = [...strikeout, ...strikeout, close]
    expect(types(after(third, ...log, endGame))).deep.equals([
      'strikeout',
      'strikeout',
      'ts_automatic_out'
    ])
    expect(
      types(after(withOrder([1, E, 3]), ...single, close, ball, endGame))
    ).includes('ts_automatic_out')
  })

  it('ends in the half the winning hit was made in', function () {
    const visitors = game().liveData.boxscore.teams.away.defense
    const homer: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing', fielder: visitors.CF! },
      { type: 'result', eventType: 'home_run' }
    ]
    const bottom = (away: number, change: Partial<GameRules>): GameState => {
      const state = after(withOrder([1, 2], change), endHalf)
      state.liveData.linescore.teams.away.runs = away
      state.liveData.linescore.outs = 2
      const { home } = state.liveData.boxscore.teams
      home.battingOrder = [home.battingOrder[0], E, home.battingOrder[2]]
      return state
    }
    const half = (state: GameState): unknown[] => {
      const { currentInning, isTopInning } = state.liveData.linescore
      return [currentInning, isTopInning, outs(state)]
    }
    const last = { scheduledInnings: 1 }
    const won = after(bottom(0, last), ...homer, close)
    expect(types(won)).deep.equals(['home_run'])
    const ended = after(won, endGame)
    expect(types(ended)).deep.equals(['home_run'])
    expect(half(ended)).deep.equals([1, false, 2])
    // The scorer who plays on has the out, as he does with the game not won.
    expect(types(after(won, ball))).deep.equals([
      'home_run',
      'ts_automatic_out'
    ])
    for (const state of [
      bottom(1, last),
      bottom(0, { scheduledInnings: 7 }),
      bottom(0, { scheduledInnings: null })
    ])
      expect(half(after(state, ...homer, close))).deep.equals([2, true, 0])
    // A run counted wrongly is taken back with nobody up, and the spot's out
    // comes then.
    const corrected = after(won, {
      type: 'gameFlow',
      kind: 'override',
      homeScore: 0
    })
    expect(types(corrected)).deep.equals(['home_run', 'ts_automatic_out'])
    expect(half(corrected)).deep.equals([2, true, 0])
    const ahead = { runAhead: [{ afterInning: 1, lead: 1 }] }
    const mercy = after(bottom(0, ahead), ...homer, close)
    expect(half(mercy)).deep.equals([1, false, 2])
    expect(
      half(after(mercy, { type: 'gameFlow', kind: 'dismissRunAhead' }))
    ).deep.equals([2, true, 0])
  })

  it('hands the actions of an out it takes back to the ending', function () {
    const start = withOrder([1, 2, 3])
    const { segments } = saved(start, [
      ...single,
      close,
      { ...vacate(2) },
      endGame
    ])
    expect(segments.at(-1)!.actions).deep.equals([close, vacate(2), endGame])
  })
})

describe('an empty spot at the edges', function () {
  it('is out before the first batter is read, in a copy', function () {
    const waiting = withOrder([E, 2, 3])
    const read = withAutomaticOutsTaken(waiting)
    expect(batter(read)).equals(2)
    expect(waiting.liveData.plays.currentPlay).equals(null)
    expect(withAutomaticOutsTaken(read)).equals(read)
  })

  it('lets the game be corrected while the batter who left finishes', function () {
    const batting = after(withOrder([1, 2, 3, 4]), ball, vacate(1))
    const override: ScoringAction = {
      type: 'gameFlow',
      kind: 'override',
      outs: 2
    }
    const corrected = after(batting, override)
    expect(outs(corrected)).equals(2)
    expect(batter(corrected)).equals(1)
    expect(corrected.liveData.boxscore.teams.away.battingIndex).equals(0)
    const elsewhere = applyAction(batting, {
      ...override,
      batter: 1,
      batterIndex: 1
    })
    expect(elsewhere.problems[0].message).includes('matching batting-order')
    expect(
      applyAction(batting, { ...override, inning: 2, batter: 1 }).problems
    ).to.have.length(1)
  })

  it('is dropped from a stored lineup once the rules take no automatic out', function () {
    const setup = copyState(setupOf(withOrder([1, E, 3, 4])))
    setup.sides.away.battingIndex = 2
    const state = game()
    const action: ScoringAction = { type: 'lineup', kind: 'roster', setup }
    expect(applyAction(state, action).problems).to.have.length(1)
    const replayed = applyAction(state, action, { replay: true })
    expect(replayed.problems).deep.equals([])
    expect(order(replayed.state)).deep.equals([1, 3, 4])
    const { state: fresh } = replayPlays(
      { plays: [], currentPlay: null },
      {
        gamePk: 'gam_short',
        setup,
        teams: state.gameData.teams,
        rules: state.gameData.rules
      }
    )
    expect(order(fresh)).deep.equals([1, 3, 4])
    expect(fresh.liveData.boxscore.teams.away.battingIndex).equals(1)
  })

  it('is dropped from a stored setup a replay could never play through', function () {
    const state = withOrder([1, 2, 3])
    const opened = (away: number[], home: number[]): GameState => {
      const setup = copyState(setupOf(state))
      setup.sides.away.battingOrder = away
      setup.sides.home.battingOrder = home
      return replayPlays(
        { plays: [], currentPlay: null },
        {
          gamePk: 'gam_short',
          setup,
          teams: state.gameData.teams,
          rules: state.gameData.rules
        }
      ).state
    }
    // With nobody to bat on either side, the outs would never end.
    const nobody = opened([E], [E, E])
    expect(order(nobody)).deep.equals([])
    expect(applyAction(nobody, ball).problems).to.have.length(1)
    const home = state.liveData.boxscore.teams.home.battingOrder
    const spots = (count: number): number[] => [
      1,
      ...Array<number>(count).fill(E)
    ]
    expect(order(opened(spots(26), home))).deep.equals([1])
    expect(order(opened(spots(25), home))).deep.equals(spots(25))
  })

  it('is passed over for the first batter of a lineup', function () {
    const state = withOrder([E, 2, 3])
    const lineup = lineupOf(lineupsOf(state), 'away', state.gameData.players)
    expect(firstBatterOf(lineup)).equals(lineup.batters[1])
    expect(firstBatterOf(null)).equals(undefined)
  })

  it('is refused beyond any real number of them', function () {
    const state = withOrder([1, 2, 3])
    const spots = (count: number): number[] => [
      1,
      ...Array<number>(count).fill(E)
    ]
    state.liveData.boxscore.teams.away.battingOrder = spots(25)
    expect(validateRoster(state)).equals(undefined)
    state.liveData.boxscore.teams.away.battingOrder = spots(26)
    expect(validateRoster(state)).includes('too many empty spots')
  })

  it('leaves the line of whoever held it once a late arrival bats there', function () {
    const left = after(withOrder([1, 2, 3, 4]), ...strikeout, close, vacate(1))
    const box = replayBoxScore(after(left, arrives(40)))
    expect(box.away.batting.map(row => row.id).slice(0, 2)).deep.equals([1, 40])
  })

  it('charges the runner to the new pitcher, no longer to the team', function () {
    const state = withOrder([1, 2, 3], {
      extraInningRunner: { fromInning: 1 },
      tiebreakerRunChargedToTeam: false
    })
    const half = after(state, endHalf, endHalf)
    const row = half.liveData.plays.currentPlay!.runners[0]
    Object.assign(row.details, {
      responsiblePitcher: null,
      chargedToTeam: true
    })
    const pitching = Object.values(
      half.liveData.boxscore.teams.home.defense
    ).find(
      id => id != null && id !== half.liveData.boxscore.teams.home.defense.P
    )!
    const changed = after(half, {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'P',
      player: pitching
    })
    const { details } = changed.liveData.plays.currentPlay!.runners[0]
    expect(details.responsiblePitcher?.id).equals(pitching)
    expect(details).not.to.have.property('chargedToTeam')
  })

  it('charges whoever stands in for the runner to the new pitcher', function () {
    const state = withOrder([1, 2, 3], {
      extraInningRunner: { fromInning: 1 },
      tiebreakerRunChargedToTeam: false
    })
    const half = after(state, endHalf, endHalf)
    const { defense } = half.liveData.boxscore.teams.home
    const pitching = Object.values(defense).find(
      id => id != null && id !== defense.P
    )!
    const ways: ScoringAction[] = [
      { type: 'gameFlow', kind: 'placeRunner', runner: 2, base: '2B' },
      { type: 'gameFlow', kind: 'override', bases: [null, 2, null] }
    ]
    for (const way of ways) {
      const changed = after(half, way, {
        type: 'lineup',
        kind: 'position',
        side: 'home',
        position: 'P',
        player: pitching
      })
      const { offense } = changed.liveData.linescore
      expect(offense.second?.id).equals(2)
      expect(offense.responsiblePitcher?.second?.id).equals(pitching)
    }
  })

  it('charges him to a pitcher whose change waited for the half to end', function () {
    const state = after(
      withOrder([1, 2, 3], {
        extraInningRunner: { fromInning: 1 },
        tiebreakerRunChargedToTeam: false
      }),
      endHalf
    )
    const batting = state.liveData.boxscore.teams.home
    const pitching = batting.defense.CF!
    const outs = [...strikeout, close, ...strikeout, close, ...strikeout]
    const last = after(state, ...outs)
    // The change waits for the play, which it finishes.
    const next = after(last, {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'P',
      player: pitching,
      effectiveAtBat: last.liveData.plays.currentPlay!.about.atBatIndex + 1
    })
    const { offense, defense } = next.liveData.linescore
    expect(defense.P?.id).equals(pitching)
    expect(offense.second?.id).equals(3)
    expect(offense.responsiblePitcher?.second?.id).equals(pitching)
  })

  it('charges a pitcher who begins the half with whoever was put on for it', function () {
    const state = withOrder([1, 2, 3, 4], {
      extraInningRunner: { fromInning: 1 },
      tiebreakerRunChargedToTeam: false
    })
    const half = after(state, endHalf, endHalf)
    const pitching = half.liveData.boxscore.teams.home.defense.CF!
    const change: ScoringAction = {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'P',
      player: pitching
    }
    const place = (runner: number, base: '1B' | '3B'): ScoringAction => ({
      type: 'gameFlow',
      kind: 'placeRunner',
      runner,
      base
    })
    const responsible = (
      game: GameState
    ): GameState['liveData']['linescore']['offense']['responsiblePitcher'] =>
      game.liveData.linescore.offense.responsiblePitcher
    const runner = half.liveData.linescore.offense.second!.id
    const moved = after(half, place(runner, '3B'), change)
    expect(bases(moved)).deep.equals([null, null, runner])
    expect(responsible(moved)?.third?.id).equals(pitching)
    const joined = after(half, place(2, '1B'), change)
    expect(responsible(joined)?.first?.id).equals(pitching)
    // A half a scorer catches up to, with outs in it, was under way.
    const caught = after(
      half,
      {
        type: 'gameFlow',
        kind: 'override',
        inning: 3,
        top: true,
        outs: 2,
        batter: 1,
        bases: [2, 3, 4]
      },
      change
    )
    expect(responsible(caught)?.first?.id).not.equals(pitching)
  })

  describe('a pitcher who comes in before a half’s first pitch', function () {
    const change = (player: number): ScoringAction => ({
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'P',
      player
    })
    const override = (
      set: Omit<Extract<ScoringAction, { type: 'gameFlow' }>, 'type' | 'kind'>
    ): ScoringAction => ({ type: 'gameFlow', kind: 'override', ...set })
    const placed = (
      runner: number,
      base: '1B' | '2B' | '3B'
    ): ScoringAction => ({
      type: 'gameFlow',
      kind: 'placeRunner',
      runner,
      base
    })
    const courtesy: ScoringAction = {
      type: 'lineup',
      kind: 'runner',
      side: 'away',
      player: 9,
      base: '2B'
    }
    const pinch: ScoringAction[] = [
      arrives(50),
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 50,
        replaces: 4
      }
    ]
    /** Who each runner is charged to: the team, the old pitcher or the new. */
    const charged = (
      start: GameState,
      ...actions: ScoringAction[]
    ): Array<'old' | 'new' | 'team' | null> => {
      const { defense } = start.liveData.boxscore.teams.home
      let state = start
      // An override says who is on base: whoever was, unless it names others.
      for (const action of actions)
        state = after(
          state,
          action.type === 'gameFlow' && action.kind === 'override'
            ? { bases: bases(state), ...action }
            : action
        )
      const { responsiblePitcher } = state.liveData.linescore.offense
      return (['first', 'second', 'third'] as const).map(base => {
        const id = responsiblePitcher?.[base]?.id
        return id == null
          ? null
          : id === defense.P
            ? 'old'
            : id === defense.CF
              ? 'new'
              : 'team'
      })
    }
    for (const toTeam of [false, true]) {
      const rule = {
        extraInningRunner: { fromInning: 2 },
        tiebreakerRunChargedToTeam: toTeam
      }
      const own = toTeam ? 'team' : 'new'
      const half = (order = [1, 2, 3, 4], due = 0): GameState => {
        const state = withOrder(order, rule)
        state.liveData.boxscore.teams.away.battingIndex = due
        return after(state, endHalf, endHalf)
      }
      const who = toTeam ? 'the team' : 'him'

      it(`leaves ${who} the men put on to start it, on any base and by any way`, function () {
        const start = half()
        const pitching = start.liveData.boxscore.teams.home.defense.CF!
        const { P } = start.liveData.boxscore.teams.home.defense
        const cases: Array<[string, ScoringAction[], unknown[]]> = [
          ['himself', [], [null, own, null]],
          ['another man', [placed(2, '2B')], [null, own, null]],
          [
            'another man by override',
            [override({ bases: [null, 2, null] })],
            [null, own, null]
          ],
          ['moved', [placed(4, '3B')], [null, null, own]],
          [
            'moved by override',
            [override({ bases: [null, null, 4] })],
            [null, null, own]
          ],
          ['a second man', [placed(2, '1B')], [own, own, null]],
          [
            'a second man by override',
            [override({ bases: [2, 4, null] })],
            [own, own, null]
          ],
          ['a courtesy runner', [courtesy], [null, own, null]],
          ['a pinch runner', pinch, [null, own, null]],
          [
            'one moved, then joined',
            [placed(4, '3B'), override({ bases: [2, null, 4] })],
            [own, null, own]
          ]
        ]
        for (const [name, setup, expected] of cases) {
          expect(charged(start, ...setup, change(pitching)), name).deep.equals(
            expected
          )
          // The pitcher named by an override begins the half the same way.
          expect(
            charged(start, ...setup, override({ pitcher: pitching })),
            `${name}, by override`
          ).deep.equals(expected)
          // Changed back, the first pitcher begins it after all.
          expect(
            charged(start, ...setup, change(pitching), change(P!)),
            `${name}, changed back`
          ).deep.equals(expected.map(to => (to === 'new' ? 'old' : to)))
        }
        // A half set as it starts, in another inning, has the same runner.
        expect(
          charged(
            start,
            override({
              inning: 3,
              top: true,
              batter: 1,
              bases: [null, 4, null]
            }),
            change(pitching)
          )
        ).deep.equals([null, own, null])
        // Whoever takes his place does, whatever else the override corrects.
        for (const set of [
          { balls: 1 },
          { outs: 1 },
          { balls: 2, strikes: 1, outs: 1 }
        ]) {
          const swap = override({ ...set, bases: [null, 2, null] })
          expect(
            charged(start, swap, change(pitching)),
            JSON.stringify(set)
          ).deep.equals([null, own, null])
          const swapped = after(start, swap)
          expect(swapped.automaticRunner).deep.equals({ runner: 2 })
          expect(
            swapped.liveData.linescore.offense.reachedOnError?.second
          ).equals(true)
        }
        // A pitcher who came in while nobody was on begins it too.
        const nobody = override({ bases: [null, null, null] })
        for (const [way, expected] of [
          [placed(2, '1B'), [own, null, null]],
          [placed(4, '2B'), [null, own, null]],
          [override({ bases: [null, 2, null] }), [null, own, null]]
        ] as const)
          expect(
            charged(start, nobody, change(pitching), way),
            JSON.stringify(way)
          ).deep.equals(expected)
        // From the first pitch he inherits them.
        const inherited = charged(start, ball, change(pitching))
        expect(inherited).deep.equals([null, toTeam ? 'team' : 'old', null])
      })

      it(`leaves ${who} the runner whatever the outs and the count are corrected to`, function () {
        const opened = half([1, 2, 3, E], 3)
        expect(outs(opened)).equals(1)
        const pitching = opened.liveData.boxscore.teams.home.defense.CF!
        for (const [start, set] of [
          [opened, { outs: 0 }],
          [opened, { outs: 2 }],
          [half(), { outs: 1 }],
          [half(), { balls: 2, strikes: 1 }]
        ] as const)
          expect(
            charged(start, override(set), change(pitching)),
            JSON.stringify(set)
          ).deep.equals([null, own, null])
      })

      it(`keeps with their pitcher the runners of a half under way, for ${who} none`, function () {
        const start = half()
        const pitching = start.liveData.boxscore.teams.home.defense.CF!
        const on = { bases: [2, 3, 4] }
        const inherited = ['old', 'old', 'old']
        // Caught up to in another half, with nobody out or some out.
        for (const set of [
          { inning: 3, top: true, outs: 0, balls: 2, strikes: 1, batter: 1 },
          { inning: 3, top: true, outs: 0, batter: 1 },
          { inning: 3, top: true, outs: 2, batter: 1 }
        ])
          expect(
            charged(start, override({ ...set, ...on }), change(pitching)),
            JSON.stringify(set)
          ).deep.equals(inherited)
        // A man then corrected onto a base was running too.
        expect(
          charged(
            start,
            override({ inning: 3, top: true, batter: 1, ...on }),
            override({ bases: [null, 3, 4] }),
            override({ bases: [2, 3, 4] }),
            change(pitching)
          )
        ).deep.equals(inherited)
        // So were those of a half caught up to in two steps.
        const caught = [
          override({ inning: 3, top: true, batter: 1, bases: [] }),
          override({ bases: [2, null, 3] })
        ]
        expect(charged(start, ...caught, change(pitching))).deep.equals([
          'old',
          null,
          'old'
        ])
        expect(
          after(start, ...caught).liveData.linescore.offense.reachedOnError
        ).deep.equals({ first: false, second: false, third: false })
        // In the same half only the runner already put on is his.
        const own4 = toTeam ? 'team' : 'new'
        for (const set of [{ outs: 1 }, { balls: 2, strikes: 1 }])
          expect(
            charged(
              start,
              override({ ...set, bases: [3, 4, null] }),
              change(pitching)
            ),
            JSON.stringify(set)
          ).deep.equals(['old', own4, null])
      })
    }

    it('charges the first inning’s runner to the starter who pitches it', function () {
      const start = withOrder([1, 2, 3, 4], {
        extraInningRunner: { fromInning: 1 },
        tiebreakerRunChargedToTeam: false
      })
      start.automaticRunner = { runner: null }
      const pitching = start.liveData.boxscore.teams.home.defense.CF!
      expect(charged(start, change(pitching), ball)).deep.equals([
        null,
        'new',
        null
      ])
    })

    it('changes nothing in an inning the rules start with nobody', function () {
      const start = after(
        withOrder([1, 2, 3, 4], {
          extraInningRunner: { fromInning: 8 },
          tiebreakerRunChargedToTeam: false
        }),
        endHalf,
        endHalf,
        placed(4, '2B')
      )
      const pitching = start.liveData.boxscore.teams.home.defense.CF!
      expect(charged(start, change(pitching))).deep.equals([null, 'old', null])
    })
  })

  it('leaves no courtesy runner behind when another man takes the place of the one he ran for', function () {
    const state = withOrder([1, 2, 3, 4], {
      extraInningRunner: { fromInning: 2 }
    })
    const runs = (player: number): ScoringAction => ({
      type: 'lineup',
      kind: 'runner',
      side: 'away',
      player,
      base: '2B'
    })
    const place: ScoringAction = {
      type: 'gameFlow',
      kind: 'placeRunner',
      runner: 2,
      base: '2B'
    }
    for (const ran of [[runs(9)], [runs(9), runs(8)]]) {
      const half = after(state, endHalf, endHalf, ...ran, place)
      const play = half.liveData.plays.currentPlay!
      expect(bases(half)).deep.equals([null, 2, null])
      expect(play.playEvents.map(event => event.details.code)).deep.equals([
        'placed_runner'
      ])
      expect(play.playEvents.map(event => event.index)).deep.equals([0])
      expect(play.runners.map(row => row.details.runner.id)).deep.equals([2])
      expect(play.runners[0].details.playIndex).equals(0)
    }
    // The man who runs for the new one is his own.
    const again = after(state, endHalf, endHalf, runs(9), place, runs(8))
    expect(
      again.liveData.plays.currentPlay!.playEvents.map(
        event => event.details.code
      )
    ).deep.equals(['placed_runner', 'ts_courtesy_runner'])
    // Once the new one is home, the stored plays say whom the pitcher left on.
    const full = withOrder([1, 2, 3, 4, 5, 6], {
      extraInningRunner: { fromInning: 2 },
      tiebreakerRunChargedToTeam: false
    })
    const { plays } = saved(full, [
      endHalf,
      endHalf,
      runs(9),
      { ...place, runner: 5 },
      ...single,
      { type: 'runnerMovement', runner: 5, to: 'home' },
      close,
      ...strikeout,
      close,
      ...strikeout,
      close,
      ...strikeout,
      close
    ])
    const { away, home } = state.gameData.teams
    const told = expandedGameStatLines(
      plays,
      { homeTeamId: String(home.id), awayTeamId: String(away.id) },
      new Set(Object.keys(state.gameData.players).map(Number))
    )
    if (told.kind !== 'lines') throw new Error(told.detail)
    const pitching = state.liveData.boxscore.teams.home.defense.P
    expect(
      told.lines.find(each => each.gumboId === pitching)?.extra.lob
    ).equals(1)
  })

  it('tells dictation of the half a winning hit was made in while the spot after it waits', function () {
    const visitors = game().liveData.boxscore.teams.away.defense
    const state = after(
      withOrder([1, 2], { scheduledInnings: 1, runAhead: [] }),
      endHalf
    )
    const { home } = state.liveData.boxscore.teams
    const [first, , third] = home.battingOrder
    home.battingOrder = [first, E, third]
    const scorer = home.battingOrder[2]
    const won = after(
      state,
      {
        type: 'gameFlow',
        kind: 'override',
        outs: 2,
        bases: [null, null, scorer]
      },
      { type: 'ballInPlay', contact: 'swing', fielder: visitors.CF! },
      { type: 'result', eventType: 'single' },
      { type: 'runnerMovement', runner: scorer, to: 'home' }
    )
    expect(won.liveData.linescore.teams.home.runs).equals(1)
    const told = upcoming(won)
    expect(told.closed).not.equals(undefined)
    const { currentInning, isTopInning, offense } =
      told.state.liveData.linescore
    expect([currentInning, isTopInning, offense.first?.id]).deep.equals([
      1,
      false,
      first
    ])
    // The next pitch still finds the out taken.
    expect(types(after(won, ball)).at(-1)).equals('ts_automatic_out')
  })

  it('tells dictation who takes the next pitch while the spot waits', function () {
    const told = promptContext(upcoming(withOrder([E, 2, 3, 4])).state)
    expect(told).contains('Batter: Player 2')
    expect(told).contains('Next batter: Player 3')
  })

  it('leaves the runners a scorer sets by hand with their pitcher', function () {
    const state = withOrder([1, 2, 3, 4], {
      extraInningRunner: { fromInning: 8 },
      tiebreakerRunChargedToTeam: true
    })
    const { defense } = state.liveData.boxscore.teams.home
    const caught = after(
      state,
      {
        type: 'gameFlow',
        kind: 'override',
        inning: 5,
        top: true,
        outs: 2,
        batter: 1,
        bases: [2, 3, 4]
      },
      {
        type: 'lineup',
        kind: 'position',
        side: 'home',
        position: 'P',
        player: defense.CF!
      }
    )
    expect(
      caught.liveData.linescore.offense.responsiblePitcher?.first?.id
    ).equals(defense.P)
  })

  it('follows a pinch runner sent in for him before a pitch', function () {
    const state = withOrder([1, 2, 3, 4], {
      extraInningRunner: { fromInning: 1 }
    })
    const half = after(state, endHalf, endHalf)
    const ran = after(half, {
      type: 'lineup',
      kind: 'runner',
      side: 'away',
      player: 9,
      base: '2B'
    })
    expect(untouchedAutomaticRunner(ran)).equals(9)
    expect(tiebreakerSetupError(ran)).equals(undefined)
    expect(
      bases(
        after(ran, {
          type: 'gameFlow',
          kind: 'placeRunner',
          runner: 2,
          base: '2B'
        })
      )
    ).deep.equals([null, 2, null])
  })

  it('lets the last runner be moved back past an empty spot’s out', function () {
    const double: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing', fielder: F.CF },
      { type: 'result', eventType: 'double' },
      close
    ]
    const opening = withOrder([1, E, 3])
    const state = after(opening, ...double)
    expect(types(state)).deep.equals(['double', 'ts_automatic_out'])
    expect(priorRunners(state)).deep.equals([{ runner: 1, from: 2, to: 1 }])
    const back = returnPriorRunner(opening, double, state, 1, 1)
    expect(bases(back!.state)).deep.equals([1, null, null])
    // As it is with nobody missing from the order.
    const full = withOrder([1, 2, 3])
    const plain = returnPriorRunner(full, double, after(full, ...double), 1, 1)
    expect(types(back!.state)).deep.equals([
      ...types(plain!.state),
      'ts_automatic_out'
    ])
    // The spot emptied only after the play was closed.
    const left: ScoringAction[] = [
      ...double,
      { type: 'lineup', kind: 'vacate', side: 'away', player: 2 }
    ]
    const later = after(full, ...left)
    expect(types(later)).deep.equals(['double', 'ts_automatic_out'])
    expect(priorRunners(later)).to.have.length(1)
    const moved = returnPriorRunner(full, left, later, 1, 1)
    expect(bases(moved!.state)).deep.equals([1, null, null])
    expect(types(moved!.state)).deep.equals(types(back!.state))
  })

  it('leaves out of the box score whoever left before the first pitch', function () {
    const loaded = withOrder([1, 2, 3, 4])
    const first = after(loaded, {
      type: 'lineup',
      kind: 'battingOrder',
      side: 'away',
      order: [1, 2, 4]
    })
    const { lineups } = after(first, ball).liveData.plays.currentPlay!
    lineups!.opened = lineupsOf(loaded)
    const played = after(first, ...strikeout, close)
    played.liveData.plays.allPlays[0].lineups!.opened = lineupsOf(loaded)
    expect(replayBoxScore(played).away.batting.map(row => row.id)).deep.equals([
      1, 2, 4
    ])
  })
})
