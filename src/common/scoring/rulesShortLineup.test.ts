import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  projectScoringGame,
  scoringIdsIn
} from '../../server/scoring/projection'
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
import { applyAction } from './apply'
import { rulesOf } from './gameRules'
import {
  foldCurrentPlay,
  foldPlay,
  recordOf,
  replayPlays,
  type Segment,
  segmentAfter
} from './gumbo'
import {
  battingSide,
  emptySpotRefusal,
  placesTaken,
  validateRoster,
  withEmptySpots
} from './lineup'
import {
  asLineup,
  lineupHistory,
  lineupOf,
  reconcileShownLineup,
  sameArrangement
} from './lineupHistory'
import { battingLineupKey, currentSetupError } from './rules'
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
  const finished: ReturnType<typeof segmentAfter>['finished'] = []
  for (const action of log) {
    const applied = applyAction(copyGame(state), action)
    expect(applied.problems).deep.equals([])
    const split = segmentAfter(state, action, applied, current)
    finished.push(...split.finished)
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
