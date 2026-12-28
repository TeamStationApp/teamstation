import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  contextOf,
  type GameSides,
  POSITIONS,
  randomFrom,
  scriptedGame
} from '../../../tools/dbLoad/scoredGames'
import {
  importedThenScoredGame,
  replayContext
} from '../../test/replayGameFixture'
import {
  after,
  close,
  F,
  game,
  single,
  strike,
  strikeout,
  TEAMS,
  walk
} from '../../test/scoringGames'
import { PRESETS } from '../gameRules/presets'
import type { GameRules } from '../gameRules/types'
import { userIdOfGumbo } from '../userId'
import { type ScoringAction, usesRunnerChain } from './actions'
import { applyAction } from './apply'
import {
  fielderOf,
  finishedPlateLine,
  playCounter,
  positionOf,
  statLines,
  strikeoutBatter
} from './credits'
import { BASEBALL_GAME_RULES, rulesOf } from './gameRules'
import { replayPlays } from './gumbo'
import { freshGame, newSetup } from './lineup'
import {
  copyGame,
  type FielderRef,
  type GamePlay,
  type GameState,
  setupOf
} from './state'

const out = (
  runner: number,
  to: '1B' | '2B' | '3B' | 'home' | 'batter',
  fielders: FielderRef[]
): ScoringAction => ({
  type: 'runnerMovement',
  runner,
  to,
  out: true,
  fielders
})
const groundOut = (fielder: number): ScoringAction[] => [
  { type: 'ballInPlay', contact: 'swing', fielder },
  { type: 'result', eventType: 'field_out', outBy: 'throw' }
]

function credits(play: GamePlay): string[] {
  return play.runners.flatMap(runner =>
    runner.credits.map(credit => `${credit.position} ${credit.credit}`)
  )
}
function last(state: GameState): GamePlay {
  return state.liveData.plays.allPlays[state.liveData.plays.allPlays.length - 1]
}

/** The kit's game with ten fielders: the hosts' tenth, 19, at SF. */
function tenFielders(): GameState {
  const roster = (
    start: number,
    count: number
  ): Array<{
    userId: string
    gumboId: number
    shortName: string
    jersey: string
  }> =>
    Array.from({ length: count }, (_, i) => ({
      userId: userIdOfGumbo(start + i),
      gumboId: start + i,
      shortName: `Player ${i + 1}`,
      jersey: String(i + 1)
    }))
  const rules = {
    ...BASEBALL_GAME_RULES,
    rules: { ...BASEBALL_GAME_RULES.rules, fielders: 10 as const }
  }
  return freshGame(
    'g1',
    TEAMS,
    newSetup(
      TEAMS,
      { away: roster(1, 9), home: roster(10, 10) },
      false,
      rules.rules
    ),
    undefined,
    rules
  )
}
const SF = 19

describe('fielding credits', function () {
  it('credits the short fielder’s putout and assist to SF', function () {
    const state = after(
      tenFielders(),
      ...groundOut(SF),
      out(1, 'batter', [SF, F['1B']]),
      close,
      { type: 'ballInPlay', contact: 'swing', fielder: F.SS },
      { type: 'result', eventType: 'field_out', outBy: 'throw' },
      out(2, 'batter', [F.SS, SF]),
      close
    )
    const [first, second] = state.liveData.plays.allPlays
    expect(credits(first)).deep.equals(['SF f_assist', '1B f_putout'])
    expect(first.runners[0].credits[0].player?.id).equals(SF)
    expect(credits(second)).deep.equals(['SS f_assist', 'SF f_putout'])
    expect(positionOf(state, SF)).equals('SF')
  })

  it('credits a 6-4-3 double play: the shortstop and second baseman assist, second and first put out', function () {
    const state = after(
      walk(game()),
      ...groundOut(F.SS),
      out(2, '1B', [F.SS, F['2B'], F['1B']]),
      out(1, '2B', [F.SS, F['2B']]),
      close
    )
    const dp = last(state)
    expect(dp.result.eventType).equals('grounded_into_double_play')
    expect(credits(dp)).deep.equals([
      'SS f_assist',
      '2B f_assist',
      '1B f_putout',
      'SS f_assist',
      '2B f_putout'
    ])
  })

  it('keeps both of the first baseman’s touches on a 3-6-3', function () {
    const state = after(
      walk(game()),
      ...groundOut(F['1B']),
      out(1, '2B', [F['1B'], F.SS]),
      out(2, '1B', [F['1B'], F.SS, F['1B']]),
      close
    )
    const dp = last(state)
    expect(credits(dp)).deep.equals([
      '1B f_assist',
      'SS f_putout',
      '1B f_assist',
      'SS f_assist',
      '1B f_putout'
    ])
  })

  it('credits the fielder who fielded a hit on the batter’s record', function () {
    const state = after(single(game()), close)
    expect(credits(last(state))).deep.equals(['CF f_fielded_ball'])
  })
})

describe('runs batted in', function () {
  it('bats in nobody when an error lets the runner score', function () {
    let state = after(
      game(),
      { type: 'result', eventType: 'triple' },
      { type: 'ballInPlay', contact: 'swing', fielder: F.SS },
      { type: 'result', eventType: 'field_error' }
    )
    expect(state.homeQueue).deep.equals([1])
    state = after(
      state,
      { type: 'fieldingPlay', fielders: [F.SS], error: F.SS },
      { type: 'runnerMovement', runner: 1, to: 'home' },
      close
    )
    const error = last(state)
    expect(state.liveData.linescore.teams.away.runs).equals(1)
    expect(error.result.rbi).equals(0)
    expect(credits(error)).deep.equals([
      'SS f_fielded_ball',
      'SS f_fielding_error'
    ])
  })

  it('makes a caught fly that scores the runner from third a sacrifice fly, batted in and no at-bat', function () {
    const state = after(
      game(),
      { type: 'result', eventType: 'triple' },
      {
        type: 'ballInPlay',
        contact: 'swing',
        fielder: F.CF,
        launchAngle: 40,
        location: { x: 0, z: -90 }
      },
      { type: 'result', eventType: 'field_out', outBy: 'catch' },
      { type: 'runnerMovement', runner: 1, to: 'home' },
      close
    )
    const fly = last(state)
    expect(fly.result.eventType).equals('sac_fly')
    expect(fly.result.rbi).equals(1)
    const lines = statLines(state.liveData.plays.allPlays)
    expect(lines.batting[2]).deep.equals({
      pa: 1,
      ab: 0,
      r: 0,
      h: 0,
      rbi: 1,
      bb: 0,
      k: 0,
      hbp: 0
    })
    expect(lines.batting[1]).includes({ pa: 1, ab: 1, h: 1, r: 1 })
  })

  it('makes a sacrifice fly that also doubles a runner off a sacrifice fly double play', function () {
    const state = after(
      walk(after(game(), { type: 'result', eventType: 'triple' })),
      { type: 'ballInPlay', contact: 'swing', fielder: F.CF },
      { type: 'result', eventType: 'field_out', outBy: 'catch' },
      { type: 'runnerMovement', runner: 1, to: 'home' },
      out(2, '1B', [F.CF, F['1B']]),
      close
    )
    expect(last(state).result.eventType).equals('sac_fly_double_play')
  })

  it('replays a caught stealing on strike three as a strikeout double play', function () {
    const actions: ScoringAction[] = [
      strike,
      strike,
      strike,
      {
        type: 'runnerMovement',
        runner: 1,
        to: '2B',
        out: true,
        reason: 'Caught Stealing',
        fielders: [F.C, F.SS]
      },
      close
    ]
    expect(usesRunnerChain(actions)).equals(false)
    let state = walk(game())
    for (const action of actions) {
      const replay = applyAction(state, action, { replay: true })
      expect(replay.problems).deep.equals([])
      state = replay.state
    }
    expect(last(state).result.eventType).equals('strikeout_double_play')
  })

  it('names a strikeout that also retires a runner, and triple plays', function () {
    const k = after(
      walk(game()),
      strike,
      strike,
      strike,
      out(1, '2B', [F.C, F.SS]),
      close
    )
    expect(last(k).result.eventType).equals('strikeout_double_play')
    const tp = after(
      walk(walk(game())),
      ...groundOut(F['3B']),
      out(3, '1B', [F['3B'], F['2B'], F['1B']]),
      out(1, '3B', [F['3B']]),
      out(2, '2B', [F['3B'], F['2B']]),
      close
    )
    expect(last(tp).result.eventType).equals('grounded_into_triple_play')
    // Caught on the fly, with both runners doubled off: not a ground ball.
    const liner = after(
      walk(walk(game())),
      { type: 'ballInPlay', contact: 'swing', fielder: F.SS },
      { type: 'result', eventType: 'field_out', outBy: 'catch' },
      out(2, '1B', [F.SS, F['1B']]),
      out(1, '2B', [F.SS]),
      close
    )
    expect(last(liner).result.eventType).equals('triple_play')
  })
})

describe('stat lines', function () {
  it('keeps each delivery with its pitcher and preserves unknown strike detail', function () {
    const state = after(
      game(),
      strike,
      { type: 'pitch', call: 'F' },
      { type: 'pitch', call: 'B' }
    )
    const play = structuredClone(state.liveData.plays.currentPlay!)
    const pitches = play.playEvents.filter(event => event.isPitch)
    pitches[0].player = { id: F.P, fullName: 'Gerrit Cole' }
    pitches[1].player = { id: F.P, fullName: 'Gerrit Cole' }
    pitches[2].player = { id: 99, fullName: 'Luis Gil' }
    const lines = statLines([play]).pitching
    expect(lines[F.P]).includes({ pitches: 2, strikes: 2 })
    expect(lines[99]).includes({ pitches: 1, strikes: 0 })
    delete pitches[2].details.call
    Reflect.deleteProperty(pitches[2].details, 'code')
    expect(statLines([play]).pitching[99]).includes({
      pitches: 1,
      strikes: null
    })
  })
  it('excludes non-deliveries marked as pitches from pitch and strike totals', function () {
    const state = after(game(), strike)
    const play = structuredClone(state.liveData.plays.currentPlay!)
    const delivery = play.playEvents.find(event => event.isPitch)!
    for (const code of [
      'N',
      'PSO',
      '.',
      '1',
      '2',
      '3',
      '+1',
      '+2',
      '+3',
      'A',
      'AC',
      'AB',
      'VB',
      'VC',
      'VP',
      'VS'
    ]) {
      const event = structuredClone(delivery)
      event.details.call = { code, description: 'Non-delivery' }
      play.playEvents.push(event)
    }
    expect(statLines([play]).pitching[F.P]).includes({ pitches: 1, strikes: 1 })
  })
  it('counts each batter and pitcher from the plays', function () {
    let state = walk(game())
    state = strikeout(state)
    state = after(state, { type: 'result', eventType: 'hit_by_pitch' })
    state = single(state)
    state = after(state, close)
    const { batting, pitching } = statLines(state.liveData.plays.allPlays)
    expect(batting[1]).includes({ pa: 1, ab: 0, bb: 1 })
    expect(batting[2]).includes({ pa: 1, ab: 1, k: 1 })
    expect(batting[3]).includes({ pa: 1, ab: 0, hbp: 1 })
    expect(batting[4]).includes({ pa: 1, ab: 1, h: 1, rbi: 0 })
    expect(pitching[F.P]).deep.equals({
      pitches: 9,
      hbp: 1,
      strikes: 4,
      outs: 1,
      h: 1,
      r: 0,
      bb: 1,
      k: 1,
      toLastBatter: 1
    })
  })

  it('leaves out a play still open and a runner-only play', function () {
    const open = after(game(), { type: 'pitch', call: 'B' })
    const current = open.liveData.plays.currentPlay!
    const lines = statLines([current])
    expect(lines.batting).deep.equals({})
    expect(lines.pitching[F.P].pitches).equals(1)
  })
})

describe('a pinch hitter at two strikes (U25, 9.15(b))', function () {
  const ball: ScoringAction = { type: 'pitch', call: 'B' }
  const bench = (name: string): ScoringAction => ({
    type: 'lineup',
    kind: 'addPlayer',
    player: name === 'Bench One' ? 19 : 20,
    side: 'away',
    name
  })
  const hitsFor = (player: number, replaces: number): ScoringAction => ({
    type: 'lineup',
    kind: 'substitute',
    side: 'away',
    player,
    replaces
  })
  /** Away 1 bats; the bench players are 19 and 20. */
  const lines = (...actions: ScoringAction[]): ReturnType<typeof statLines> =>
    statLines(
      after(game(), bench('Bench One'), bench('Bench Two'), ...actions, close)
        .liveData.plays.allPlays
    )
  const line = (
    got: ReturnType<typeof statLines>,
    id: number
  ): { pa: number; ab: number; k: number; bb: number } | undefined => {
    const batting = got.batting[id]
    return batting == null
      ? undefined
      : { pa: batting.pa, ab: batting.ab, k: batting.k, bb: batting.bb }
  }

  it('charges the strikeout of one sent in at 0-2 to the batter he replaced', function () {
    const got = lines(strike, strike, hitsFor(19, 1), strike)
    expect(line(got, 1)).deep.equals({ pa: 1, ab: 1, k: 1, bb: 0 })
    expect(line(got, 19)).equals(undefined)
    expect(got.pitching[F.P].k).equals(1)
  })

  it('leaves the strikeout of one sent in at 1-1 with him', function () {
    const got = lines(ball, strike, hitsFor(19, 1), strike, strike)
    expect(line(got, 19)).deep.equals({ pa: 1, ab: 1, k: 1, bb: 0 })
    expect(line(got, 1)).equals(undefined)
  })

  it('leaves a walk after he came in at 0-2 with him', function () {
    const got = lines(strike, strike, hitsFor(19, 1), ball, ball, ball, ball)
    expect(line(got, 19)).deep.equals({ pa: 1, ab: 0, k: 0, bb: 1 })
    expect(line(got, 1)).equals(undefined)
  })

  it('charges the man the first sent in at two strikes replaced', function () {
    const second = lines(
      strike,
      hitsFor(19, 1),
      strike,
      hitsFor(20, 19),
      strike
    )
    expect(line(second, 19)).deep.equals({ pa: 1, ab: 1, k: 1, bb: 0 })
    expect(line(second, 1)).equals(undefined)
    expect(line(second, 20)).equals(undefined)
    const first = lines(strike, strike, hitsFor(19, 1), hitsFor(20, 19), strike)
    expect(line(first, 1)).deep.equals({ pa: 1, ab: 1, k: 1, bb: 0 })
    expect(line(first, 19)).equals(undefined)
    expect(line(first, 20)).equals(undefined)
  })
})

describe('stat lines by the game’s rules', function () {
  const IPRIDE = PRESETS['ipride.C'].rules
  const struckOut = (): GamePlay =>
    structuredClone(strikeout(game()).liveData.plays.allPlays[0])

  it('counts a foul-out as a strikeout only where the rules say so', function () {
    const play = struckOut()
    play.source.teamstation.foulOut = true
    const counted = statLines([play], IPRIDE)
    expect(counted.batting[1]).includes({ pa: 1, ab: 1, k: 1 })
    expect(counted.pitching[F.P].k).equals(1)
    const not = statLines([play], { ...IPRIDE, foulOutIsStrikeout: false })
    expect(not.batting[1]).includes({ pa: 1, ab: 1, k: 0 })
    expect(not.pitching[F.P].k).equals(0)
    expect(not.pitching[F.P].outs).equals(1)
  })

  it('charges a pinch hitter’s strikeout one strike short of the game’s out', function () {
    const plays = after(
      game(),
      {
        type: 'lineup',
        kind: 'addPlayer',
        player: 19,
        side: 'away',
        name: 'Bench'
      },
      strike,
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 19,
        replaces: 1
      },
      strike,
      strike,
      close
    ).liveData.plays.allPlays
    const play = plays.find(each => each.result.eventType === 'strikeout')!
    expect(strikeoutBatter(play)).equals(19)
    expect(strikeoutBatter(play, 2)).equals(1)
    expect(finishedPlateLine(play)).deep.equals({ id: 19, hits: 0, atBats: 1 })
    expect(
      finishedPlateLine(play, {
        ...BASEBALL_GAME_RULES.rules,
        strikesForOut: 2
      })
    ).deep.equals({ id: 1, hits: 0, atBats: 1 })
    expect(
      statLines(plays, { ...BASEBALL_GAME_RULES.rules, strikesForOut: 2 })
        .batting[1]
    ).includes({ pa: 1, k: 1 })
    // A foul-out the rules count as no strikeout stays the pinch hitter's.
    const fouled = structuredClone(plays)
    const out = fouled.find(each => each.result.eventType === 'strikeout')!
    out.source.teamstation.foulOut = true
    const notK = statLines(fouled, {
      ...BASEBALL_GAME_RULES.rules,
      strikesForOut: 2,
      foulOutIsStrikeout: false
    })
    expect(notK.batting[19]).includes({ pa: 1, ab: 1, k: 0 })
    expect(notK.batting[1]).equals(undefined)
    // The imported scoreboard charges it the same way.
    expect(
      finishedPlateLine(out, {
        ...BASEBALL_GAME_RULES.rules,
        strikesForOut: 2,
        foulOutIsStrikeout: false
      })
    ).deep.equals({ id: 19, hits: 0, atBats: 1 })
    expect(
      finishedPlateLine(out, {
        ...BASEBALL_GAME_RULES.rules,
        strikesForOut: 2,
        foulOutIsStrikeout: true
      })
    ).deep.equals({ id: 1, hits: 0, atBats: 1 })
  })

  it('gives no pitcher an automatic out', function () {
    const play = struckOut()
    play.result.eventType = 'ts_automatic_out'
    const lines = statLines([play], IPRIDE)
    expect(lines.pitching[F.P].outs).equals(0)
    expect(lines.batting).deep.equals({})
  })

  it('counts Baseball’s games as it always has', function () {
    let state = walk(game())
    state = strikeout(state)
    state = after(state, { type: 'result', eventType: 'hit_by_pitch' })
    state = single(state)
    state = after(state, close)
    const plays = state.liveData.plays.allPlays
    expect(statLines(plays, BASEBALL_GAME_RULES.rules)).deep.equals(
      statLines(plays)
    )
  })
})

describe('counting each finished play of a replay once', function () {
  this.timeout(20000)

  /**
   * Checks one replay's counters against `statLines` at each state it is
   * given: of the finished plays, as the board counts them, and with the
   * at-bat in progress, as the box does.
   */
  function sameLines(rules: GameRules): (state: GameState) => void {
    const finished = playCounter(rules)
    const every = playCounter(rules)
    return state => {
      const { allPlays, currentPlay } = state.liveData.plays
      const plays = currentPlay == null ? allPlays : [...allPlays, currentPlay]
      expect(finished(allPlays)).deep.equals(statLines(allPlays, rules))
      expect(every(plays)).deep.equals(statLines(plays, rules))
    }
  }

  /** Applies each action as a replay does, checking the lines after each. */
  function replayed(start: GameState, ...actions: ScoringAction[]): GameState {
    const check = sameLines(rulesOf(start).rules)
    let state = start
    for (const action of actions) {
      const applied = applyAction(copyGame(state), action, {
        inPlace: true,
        replay: true
      })
      expect(applied.problems, JSON.stringify(action)).deep.equals([])
      state = applied.state
      check(state)
    }
    return state
  }

  const strikeouts = (count: number): ScoringAction[] =>
    Array.from({ length: count }, () => [strike, strike, strike, close]).flat()
  const linesOf = (state: GameState): ReturnType<typeof statLines> =>
    statLines(state.liveData.plays.allPlays, rulesOf(state).rules)

  const roster = (base: number): GameSides['home']['players'] =>
    Array.from({ length: 12 }, (_, i) => ({
      gumboId: base + i,
      first: 'Load',
      last: `Player ${i}`,
      ...(i < POSITIONS.length ? { position: POSITIONS[i] } : {})
    }))
  const sides: GameSides = {
    away: { id: 'tem_away', name: 'Away', players: roster(1000) },
    home: { id: 'tem_home', name: 'Home', players: roster(2000) }
  }

  it('gives the lines of scripted games with relievers and corrections after every action', async function () {
    for (const seed of [3, 9, 17]) {
      const stored = await scriptedGame('gam_counted', sides, {
        innings: 4,
        final: seed === 9,
        random: randomFrom(seed),
        reliefEvery: 2,
        correctEvery: 5
      })
      expect(stored.lineupChanges).above(0)
      expect(stored.corrections).above(0)
      const check = sameLines(BASEBALL_GAME_RULES.rules)
      let actions = 0
      const { problems } = replayPlays(
        stored,
        contextOf('gam_counted', sides),
        state => {
          check(state)
          actions++
        }
      )
      expect(problems).deep.equals([])
      expect(actions).above(100)
    }
  })

  it('gives the lines of a game imported first and then scored here', async function () {
    const check = sameLines(BASEBALL_GAME_RULES.rules)
    const replay = replayPlays(
      await importedThenScoredGame(),
      replayContext(),
      check
    )
    expect(replay.derived).above(2)
    expect(replay.segments.length).above(2)
  })

  it('gives the lines of a game with ten fielders', function () {
    const state = replayed(
      tenFielders(),
      { type: 'ballInPlay', contact: 'swing', fielder: SF },
      { type: 'result', eventType: 'field_out', outBy: 'catch' },
      close,
      ...strikeouts(4)
    )
    expect(credits(state.liveData.plays.allPlays[0])).includes('SF f_putout')
    expect(linesOf(state).pitching[F.P].outs).equals(2 + 1)
  })

  it('charges a strikeout to the batter a pinch hitter replaced', function () {
    const state = replayed(
      game(),
      {
        type: 'lineup',
        kind: 'addPlayer',
        player: 19,
        side: 'away',
        name: 'Bench'
      },
      strike,
      strike,
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: 19,
        replaces: 1
      },
      ...strikeouts(1).slice(2),
      ...strikeouts(4)
    )
    expect(linesOf(state).batting[1]).includes({ pa: 1, k: 1 })
    expect(linesOf(state).batting[19]).equals(undefined)
  })

  it('keeps each pitcher’s last batter through a change inside an at-bat', function () {
    const state = replayed(
      game(),
      ...strikeouts(1),
      {
        type: 'lineup',
        kind: 'addPlayer',
        player: 20,
        side: 'home',
        name: 'Reliever'
      },
      strike,
      { type: 'pitch', call: 'B' },
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'home',
        player: 20,
        replaces: F.P,
        position: 'P'
      },
      ...strikeouts(1).slice(1),
      ...strikeouts(7)
    )
    const { pitching } = linesOf(state)
    expect(pitching[F.P]).includes({ pitches: 5, toLastBatter: 2 })
    expect(pitching[20].toLastBatter).equals(3)
  })

  it('counts an intentional walk, which hides no pitch', function () {
    const state = replayed(
      game(),
      ...strikeouts(1),
      { type: 'result', eventType: 'intent_walk' },
      ...strikeouts(4)
    )
    expect(linesOf(state).batting[2]).includes({ pa: 1, ab: 0, bb: 1 })
    expect(linesOf(state).pitching[F.P].toLastBatter).equals(3)
  })

  it('counts by other rules than Baseball’s: an automatic out and a foul-out', function () {
    const plays = structuredClone(
      after(game(), ...strikeouts(8)).liveData.plays.allPlays
    )
    plays[1].result.eventType = 'ts_automatic_out'
    plays[2].source.teamstation.foulOut = true
    for (const foulOutIsStrikeout of [true, false]) {
      const rules = { ...PRESETS['ipride.C'].rules, foulOutIsStrikeout }
      const count = playCounter(rules)
      for (let length = 0; length <= plays.length; length++) {
        const list = plays.slice(0, length)
        expect(count(list), `${length} plays`).deep.equals(
          statLines(list, rules)
        )
      }
      const { batting, pitching } = count(plays)
      // Five of the eight outs are against him, one of them automatic.
      expect(pitching[F.P].outs).equals(4)
      expect(batting[2]).equals(undefined)
      expect(batting[3].k).equals(foulOutIsStrikeout ? 1 : 0)
    }
  })

  it('starts again for a shorter list, and for one with another play in the middle', function () {
    const { rules } = BASEBALL_GAME_RULES
    const { allPlays } = after(game(), ...strikeouts(8)).liveData.plays
    const other = [...allPlays]
    other[2] = structuredClone(allPlays[2])
    other[2].result.eventType = 'walk'
    const count = playCounter(rules)
    for (const list of [
      allPlays,
      allPlays.slice(0, 4),
      allPlays,
      other,
      allPlays,
      allPlays.slice(0, 1),
      [],
      allPlays
    ])
      expect(count(list)).deep.equals(statLines(list, rules))
    expect(count(other)).not.deep.equals(count(allPlays))
  })

  it('leaves an answer it gave as it was, and takes nothing from a change to it', function () {
    const { rules } = BASEBALL_GAME_RULES
    const { allPlays } = after(game(), ...strikeouts(8)).liveData.plays
    const count = playCounter(rules)
    const early = count(allPlays.slice(0, 5))
    const before = structuredClone(early)
    const late = count(allPlays)
    expect(early).deep.equals(before)
    late.batting[1].k = 99
    late.pitching[F.P].outs = 99
    expect(count(allPlays)).deep.equals(statLines(allPlays, rules))
  })

  it('reads a play again only while it is one of the last two', function () {
    const reads = new Map<number, number>()
    const plays = after(game(), ...strikeouts(9)).liveData.plays.allPlays.map(
      (play, index) => {
        const { runners } = play
        return Object.defineProperty({ ...play }, 'runners', {
          get: () => {
            reads.set(index, (reads.get(index) ?? 0) + 1)
            return runners
          }
        })
      }
    )
    const count = playCounter(BASEBALL_GAME_RULES.rules)
    for (let length = 1; length <= plays.length; length++)
      for (let action = 0; action < 5; action++) count(plays.slice(0, length))
    // Ten times as one of the last two, then once to be kept.
    expect([...reads.values()]).deep.equals([
      ...plays.slice(2).map(() => 11),
      10,
      5
    ])
  })
})

describe('a stand-in at an empty position (U13)', function () {
  // The hosts field with nobody at short or first.
  function shortHanded(): GameState {
    const start = game()
    const setup = setupOf(start)
    setup.sides.home.defense.SS = null
    setup.sides.home.defense['1B'] = null
    return after(start, { type: 'lineup', kind: 'roster', setup })
  }

  it('credits the position and no player for a putout and an assist', function () {
    const state = after(
      shortHanded(),
      { type: 'ballInPlay', contact: 'swing', fielder: 'SS' },
      { type: 'result', eventType: 'field_out', outBy: 'throw' },
      out(1, 'batter', ['SS', '1B']),
      close
    )
    const play = last(state)
    expect(play.hitData?.position).equals('SS')
    expect(play.hitData?.fielder).equals(undefined)
    const credited = play.runners.flatMap(runner => runner.credits)
    expect(credited).deep.equals([
      { credit: 'f_assist', position: 'SS' },
      { credit: 'f_putout', position: '1B' }
    ])
    expect(credited.some(credit => credit.player != null)).equals(false)
  })

  it('credits a player beside the stand-in he threw to', function () {
    const state = after(
      shortHanded(),
      { type: 'ballInPlay', contact: 'swing', fielder: F['3B'] },
      { type: 'result', eventType: 'field_out', outBy: 'throw' },
      out(1, 'batter', [F['3B'], '1B']),
      close
    )
    expect(credits(last(state))).deep.equals(['3B f_assist', '1B f_putout'])
    const [assist, putout] = last(state).runners[0].credits
    expect(assist.player?.id).equals(F['3B'])
    expect(putout.player).equals(undefined)
  })

  it('charges an error to the position, nobody named', function () {
    const state = after(
      shortHanded(),
      { type: 'ballInPlay', contact: 'swing', fielder: 'SS' },
      { type: 'result', eventType: 'field_error' },
      { type: 'fieldingPlay', fielders: ['SS'], error: 'SS' },
      close
    )
    const play = last(state)
    expect(credits(play)).deep.equals([
      'SS f_fielded_ball',
      'SS f_fielding_error'
    ])
    expect(play.runners[0].credits.every(c => c.player == null)).equals(true)
    expect(play.source.teamstation.errorCredit?.position).equals('SS')
    expect(play.source.teamstation.errorCredit?.player).equals(undefined)
    expect(
      play.source.teamstation.errorCredit?.defensiveRoute.map(
        hop => hop.position
      )
    ).deep.equals(['SS'])
  })

  it('refuses a stand-in at a position somebody is playing', function () {
    const refused = applyAction(shortHanded(), {
      type: 'ballInPlay',
      contact: 'swing',
      fielder: '3B'
    })
    expect(refused.problems.map(problem => problem.code)).deep.equals([
      'unknownPlayer'
    ])
    const relay = applyAction(
      after(
        shortHanded(),
        { type: 'ballInPlay', contact: 'swing', fielder: F['3B'] },
        { type: 'result', eventType: 'field_out', outBy: 'throw' }
      ),
      {
        type: 'fieldingPlay',
        fielders: ['2B'],
        error: '2B'
      }
    )
    expect(relay.problems).has.length(1)
  })

  it('names the position in the play-by-play', function () {
    const state = after(
      shortHanded(),
      { type: 'ballInPlay', contact: 'swing', fielder: 'SS' },
      { type: 'result', eventType: 'field_out', outBy: 'throw' },
      out(1, 'batter', ['SS', '1B']),
      close
    )
    expect(positionOf(state, 'SS')).equals('SS')
    expect(fielderOf(state, '1B')).deep.equals({ position: '1B' })
    expect(fielderOf(state, F['3B'])).deep.equals({
      player: { id: F['3B'], fullName: 'Player 6' },
      position: '3B'
    })
  })
})
