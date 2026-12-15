import { expect } from 'chai'
import { asEither, asNull } from 'cleaners'
import { describe, it } from 'mocha'

import { after, F, game, TEAMS } from '../../test/scoringGames'
import { userIdOfGumbo } from '../userId'
import type { ScoringAction } from './actions'
import { applyAction } from './apply'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame,
  rulesOf
} from './gameRules'
import { replayPlays } from './gumbo'
import { freshGame, newSetup } from './lineup'
import {
  ALL_POSITIONS,
  asDefenseOf,
  asGameSetup,
  asGameState,
  asPosition,
  asSessionId,
  copyGame,
  copyGameState,
  copyState,
  defensesWithin,
  type GameSetup,
  type GameState,
  isPosition,
  POSITIONS,
  positionsFor,
  positionsIn,
  setupOf
} from './state'

/** Ten fielders: the nine and a short fielder. */
const TEN: GameRulesForGame = {
  ...BASEBALL_GAME_RULES,
  rules: { ...BASEBALL_GAME_RULES.rules, fielders: 10 }
}
const NINE_KEYS = [...POSITIONS].sort()
const TEN_KEYS = [...POSITIONS, 'SF'].sort()
const SF_REFUSED = {
  code: 'malformed',
  message: 'SF is not a position in this game'
}

/** The kit's nine a side: visitors 1-9, the home side 10-18. */
function rosters(): Record<
  'away' | 'home',
  Array<{ userId: string; gumboId: number; shortName: string; jersey: string }>
> {
  const side = (
    start: number
  ): Array<{
    userId: string
    gumboId: number
    shortName: string
    jersey: string
  }> =>
    Array.from({ length: 9 }, (_, i) => ({
      userId: userIdOfGumbo(start + i),
      gumboId: start + i,
      shortName: `Player ${i + 1}`,
      jersey: String(i + 1)
    }))
  return { away: side(1), home: side(10) }
}

/** The kit's game with ten fielders: SF is a position nobody plays. */
function tenGame(): GameState {
  return freshGame(
    'g1',
    TEAMS,
    newSetup(TEAMS, rosters(), false, TEN.rules),
    undefined,
    TEN
  )
}

const keysOf = (record: object): string[] => Object.keys(record).sort()

describe('the positions a game fields', function () {
  it('are the first of every position its rules field', function () {
    expect(ALL_POSITIONS).deep.equals([...POSITIONS, 'SF', 'EF'])
    expect(positionsFor({ fielders: 9 })).deep.equals(POSITIONS)
    expect(positionsFor({ fielders: 10 })).deep.equals([...POSITIONS, 'SF'])
    expect(positionsFor({ fielders: 11 })).deep.equals([
      ...POSITIONS,
      'SF',
      'EF'
    ])
    expect(positionsFor(BASEBALL_GAME_RULES.rules)).deep.equals(POSITIONS)
  })

  it('names SF and EF positions, and nothing else new', function () {
    expect(isPosition('SF')).equals(true)
    expect(isPosition('EF')).equals(true)
    expect(isPosition('DH')).equals(false)
    expect(asPosition('SF')).equals('SF')
    expect(() => asPosition('X')).throws(TypeError)
  })

  it('reads the positions a record holds: the nine, and SF or EF only with a key', function () {
    const nine = Object.fromEntries(POSITIONS.map(position => [position, 1]))
    expect(positionsIn(nine)).deep.equals(POSITIONS)
    expect(positionsIn({ ...nine, SF: null })).deep.equals([...POSITIONS, 'SF'])
    expect(positionsIn({ ...nine, DH: 3, X: 4 })).deep.equals(POSITIONS)
    expect(positionsIn({})).deep.equals(POSITIONS)
  })
})

describe('a defence cleaned', function () {
  it('round-trips a baseball setup with exactly its nine keys', function () {
    const setup = newSetup(TEAMS, rosters())
    expect(keysOf(setup.sides.home.defense)).deep.equals(NINE_KEYS)
    const cleaned = asGameSetup(JSON.parse(JSON.stringify(setup)))
    expect(cleaned).deep.equals(setup)
    expect(keysOf(cleaned.sides.home.defense)).deep.equals(NINE_KEYS)
    expect(keysOf(cleaned.sides.away.defense)).deep.equals(NINE_KEYS)
  })

  it('keeps a softball setup’s SF, empty and then held', function () {
    const setup = newSetup(TEAMS, rosters(), false, TEN.rules)
    expect(setup.sides.home.defense.SF).equals(null)
    const empty = asGameSetup(JSON.parse(JSON.stringify(setup)))
    expect(keysOf(empty.sides.home.defense)).deep.equals(TEN_KEYS)
    expect(empty.sides.home.defense.SF).equals(null)
    setup.sides.home.defense.RF = null
    setup.sides.home.defense.SF = F.RF
    const held = asGameSetup(JSON.parse(JSON.stringify(setup)))
    expect(held.sides.home.defense.SF).equals(F.RF)
  })

  it('leaves no SF or EF key in a baseball play’s lineups, even outside exactly', function () {
    const lineups = game().liveData.plays.currentPlay!.lineups!
    for (const moment of [lineups.opened, lineups.began])
      for (const side of ['away', 'home'] as const) {
        expect(keysOf(moment[side].defense)).deep.equals(NINE_KEYS)
        expect('SF' in moment[side].defense).equals(false)
        expect('EF' in moment[side].defense).equals(false)
      }
    const ten = tenGame().liveData.plays.currentPlay!.lineups!
    expect(keysOf(ten.opened.home.defense)).deep.equals(TEN_KEYS)
  })

  it('keeps the keys a record has, and requires the nine', function () {
    const asHeld = asDefenseOf(asEither(asNull, asSessionId))
    const nine = Object.fromEntries(
      POSITIONS.map((position, i) => [position, i + 1])
    )
    expect(asHeld(nine)).deep.equals(nine)
    expect(keysOf(asHeld(nine))).deep.equals(NINE_KEYS)
    expect(asHeld({ ...nine, SF: null })).deep.equals({ ...nine, SF: null })
    const { P: _pitcher, ...noPitcher } = nine
    expect(() => asHeld(noPitcher)).throws()
  })
})

describe('a game’s rules', function () {
  it('come with a fresh game, and set the positions of its linescore', function () {
    const baseball = game()
    expect(baseball.gameData.rules).equals(BASEBALL_GAME_RULES)
    expect(keysOf(baseball.liveData.linescore.defense)).deep.equals(NINE_KEYS)
    expect(keysOf(baseball.liveData.boxscore.teams.home.defense)).deep.equals(
      NINE_KEYS
    )
    const ten = tenGame()
    expect(ten.gameData.rules).equals(TEN)
    expect(keysOf(ten.liveData.linescore.defense)).deep.equals(TEN_KEYS)
    expect(ten.liveData.linescore.defense.SF).equals(null)
  })

  it('round-trip through the state cleaner, and read as baseball when absent', function () {
    const state = game()
    const json: { gameData: { rules?: unknown } } = JSON.parse(
      JSON.stringify(state)
    )
    expect(asGameState(json).gameData.rules).deep.equals(BASEBALL_GAME_RULES)
    const ten = asGameState(JSON.parse(JSON.stringify(tenGame())))
    expect(ten.gameData.rules).deep.equals(TEN)
    expect(keysOf(ten.liveData.linescore.defense)).deep.equals(TEN_KEYS)
    delete json.gameData.rules
    expect(asGameState(json).gameData.rules).deep.equals(BASEBALL_GAME_RULES)
  })

  it('are read by rulesOf, baseball for a state without, and shared by a copy', function () {
    const ten = tenGame()
    expect(rulesOf(ten)).equals(TEN)
    expect(rulesOf({ gameData: {} })).equals(BASEBALL_GAME_RULES)
    expect(copyGame(ten).gameData.rules).equals(ten.gameData.rules)
  })

  it('are shared by a whole-state copy, which copies everything else', function () {
    const ten = tenGame()
    const copy = copyGameState(ten)
    expect(copy.gameData.rules).equals(ten.gameData.rules)
    expect(copy).deep.equals(copyState(ten))
    expect(copy.liveData).not.equals(ten.liveData)
    expect(copy.gameData.teams).not.equals(ten.gameData.teams)
    const { rules, ...gameData } = ten.gameData
    const without = { ...ten, gameData } as unknown as GameState
    expect('rules' in copyGameState(without).gameData).equals(false)
    expect('rules' in copyGame(without).gameData).equals(false)
    expect(rules).equals(TEN)
  })
})

describe('a position an action names outside the game’s', function () {
  const ballToSF: ScoringAction = {
    type: 'ballInPlay',
    contact: 'swing',
    fielder: 'SF'
  }

  it('refuses a ball in play fielded by SF in a nine-fielder game', function () {
    const state = game()
    const applied = applyAction(state, ballToSF)
    expect(applied.problems).deep.equals([SF_REFUSED])
    expect(applied.state).equals(state)
  })

  it('lets a stand-in at an empty SF field it in a ten-fielder game', function () {
    const applied = applyAction(tenGame(), ballToSF)
    expect(applied.problems).deep.equals([])
    const play = applied.state.liveData.plays.currentPlay!
    expect(play.hitData?.position).equals('SF')
    expect(play.hitData?.fielder).equals(undefined)
  })

  const throwOut: ScoringAction = {
    type: 'runnerMovement',
    runner: 1,
    to: '2B',
    out: true,
    fielders: [F.C, 'SF']
  }
  const hit = (state: GameState): GameState =>
    after(
      state,
      { type: 'ballInPlay', contact: 'swing', fielder: F.LF },
      { type: 'result', eventType: 'single' }
    )

  it('refuses a runner’s out SF made in a nine-fielder game', function () {
    const state = hit(game())
    const applied = applyAction(state, throwOut)
    expect(applied.problems).deep.equals([SF_REFUSED])
    expect(applied.state).equals(state)
  })

  it('credits SF with the putout of a runner in a ten-fielder game', function () {
    const applied = applyAction(hit(tenGame()), throwOut)
    expect(applied.problems).deep.equals([])
    const play = applied.state.liveData.plays.currentPlay!
    const out = play.runners.find(
      runner => runner.details.runner.id === 1 && runner.movement.isOut
    )!
    expect(out.credits).to.deep.include({
      player: { id: F.C, fullName: 'Player 2' },
      credit: 'f_assist',
      position: 'C'
    })
    expect(out.credits).to.deep.include({
      credit: 'f_putout',
      position: 'SF'
    })
  })

  const toSF = (player: number, effectiveAtBat?: number): ScoringAction => ({
    type: 'lineup',
    kind: 'position',
    side: 'home',
    position: 'SF',
    player,
    ...(effectiveAtBat == null ? {} : { effectiveAtBat })
  })

  it('refuses a lineup move to SF or EF in a nine-fielder game', function () {
    for (const position of ['SF', 'EF'] as const) {
      const state = game()
      const applied = applyAction(state, {
        type: 'lineup',
        kind: 'position',
        side: 'home',
        position,
        player: F.RF
      })
      expect(applied.problems).deep.equals([
        {
          code: 'malformed',
          message: `${position} is not a position in this game`
        }
      ])
      expect(applied.state).equals(state)
      expect(
        keysOf(applied.state.liveData.boxscore.teams.home.defense)
      ).deep.equals(NINE_KEYS)
    }
  })

  it('moves a player to SF in a ten-fielder game', function () {
    const applied = applyAction(tenGame(), toSF(F.RF))
    expect(applied.problems).deep.equals([])
    const defense = applied.state.liveData.boxscore.teams.home.defense
    expect(defense.SF).equals(F.RF)
    expect(defense.RF).equals(null)
  })

  it('refuses a deferred move to SF in a nine-fielder game before storing it', function () {
    const state = game()
    const ahead = state.liveData.plays.currentPlay!.about.atBatIndex + 2
    const applied = applyAction(state, toSF(F.RF, ahead))
    expect(applied.problems).deep.equals([SF_REFUSED])
    expect(applied.state.deferredLineups).equals(undefined)
    const ten = tenGame()
    const deferred = applyAction(ten, toSF(F.RF, ahead))
    expect(deferred.problems).deep.equals([])
    expect(deferred.state.deferredLineups).length(1)
    expect(deferred.state.deferredLineups![0].position).equals('SF')
  })
})

describe('a setup taken into a fold', function () {
  /** A stored setup whose home side has its right fielder at SF. */
  function withShortFielder(): GameSetup {
    const raw = JSON.parse(JSON.stringify(newSetup(TEAMS, rosters())))
    raw.sides.home.defense.RF = null
    raw.sides.home.defense.SF = F.RF
    return asGameSetup(raw)
  }

  it('keeps only the game’s positions from a roster action’s setup', function () {
    const action: ScoringAction = {
      type: 'lineup',
      kind: 'roster',
      setup: withShortFielder()
    }
    const nine = applyAction(game(), action)
    expect(nine.problems).deep.equals([])
    const home = nine.state.liveData.boxscore.teams.home.defense
    expect(keysOf(home)).deep.equals(NINE_KEYS)
    expect(home.RF).equals(null)
    const ten = applyAction(tenGame(), action)
    expect(ten.problems).deep.equals([])
    expect(ten.state.liveData.boxscore.teams.home.defense.SF).equals(F.RF)
    // The action's own setup is not changed.
    expect((action as { setup: GameSetup }).setup.sides.home.defense.SF).equals(
      F.RF
    )
  })

  it('keeps only the game’s positions from a stored setup a replay starts from', function () {
    const setup = withShortFielder()
    const context = { gamePk: 'g1', teams: TEAMS, setup }
    const nine = replayPlays(
      { plays: [], currentPlay: null },
      { ...context, rules: BASEBALL_GAME_RULES }
    )
    expect(keysOf(nine.state.liveData.boxscore.teams.home.defense)).deep.equals(
      NINE_KEYS
    )
    const ten = replayPlays(
      { plays: [], currentPlay: null },
      { ...context, rules: TEN }
    )
    expect(ten.state.liveData.boxscore.teams.home.defense.SF).equals(F.RF)
  })

  it('keeps a baseball setup’s nine as they are', function () {
    const setup = setupOf(game())
    const within = defensesWithin(setup.sides, POSITIONS)
    expect(within).deep.equals(setup.sides)
    expect(keysOf(within.home.defense)).deep.equals(NINE_KEYS)
    expect(within.home.defense).not.equals(setup.sides.home.defense)
  })
})
