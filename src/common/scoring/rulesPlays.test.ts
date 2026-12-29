import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  after,
  ball,
  bases,
  close,
  game,
  outs,
  runs,
  strike,
  TEAMS
} from '../../test/scoringGames'
import { rulesForGame } from '../gameRules/forGame'
import { type PresetId, PRESETS } from '../gameRules/presets'
import type { GameRules } from '../gameRules/types'
import { gumboViolations } from '../gumbo/validate'
import type { GumboPlay } from '../gumboPlay'
import { userIdOfGumbo } from '../userId'
import type { ScoringAction } from './actions'
import { applyAction } from './apply'
import type { GameRulesForGame } from './gameRules'
import {
  foldCurrentPlay,
  foldPlay,
  replayPlays,
  type Segment,
  segmentAfter,
  storedRecordOf
} from './gumbo'
import { freshGame, newSetup } from './lineup'
import { moreEligibility, RULED_OUT } from './rules'
import { asGamePlay, type GamePlay, type GameState, setupOf } from './state'
import { saidFromDescription } from './storedNames'

/** The kit's nine a side: visitors 1-9, the home side 10-18 (P 10, C 11). */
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

/** A preset's rules on both sides, with `change` over its switches. */
function rulesFor(
  presetId: PresetId,
  change: Partial<GameRules> = {}
): GameRulesForGame {
  const chain = { presetId, rules: { ...PRESETS[presetId].rules, ...change } }
  return rulesForGame({ homeRules: chain, awayRules: chain })
}

/** The kit's game under `rules`, with the home catcher's place `catcher`. */
function gameUnder(
  rules: GameRulesForGame,
  catcher: number | null = 11
): GameState {
  const setup = newSetup(TEAMS, rosters(), false, rules.rules)
  setup.sides.home.defense.C = catcher
  return freshGame('g1', TEAMS, setup, undefined, rules)
}

const IPRIDE_C = rulesFor('ipride.C')
const FOUL_OUT = rulesFor('usaSoftball.slowpitch.mens.C')
const CATCHER = 11
const PITCHER = 10

const pitch = (call: 'B' | 'C' | 'F' | 'U'): ScoringAction => ({
  type: 'pitch',
  call
})
const hitBatter = (inZone?: boolean): ScoringAction => ({
  type: 'result',
  eventType: 'hit_by_pitch',
  ...(inZone == null ? {} : { inZone })
})
const bunt: ScoringAction = {
  type: 'ballInPlay',
  contact: 'bunt',
  fielder: 15,
  trajectory: 'ground_ball'
}
const illegalPitch: ScoringAction = {
  type: 'batteryEvent',
  kind: 'illegal_pitch'
}
/** The batter triples, and the next one walks: runners on first and third. */
const cornersFrom = (start: GameState): ScoringAction[] => [
  { type: 'ballInPlay', contact: 'swing', fielder: 16 },
  { type: 'result', eventType: 'triple' },
  close,
  ...Array.from({ length: 4 - start.liveData.linescore.balls }, () => ball),
  close
]

function count(state: GameState): string {
  const line = state.liveData.linescore
  return `${line.balls}-${line.strikes}`
}
function currentPlay(state: GameState): GamePlay {
  return state.liveData.plays.currentPlay!
}

/**
 * Scores the actions as a session does, folding each completed play with the
 * setup before its first action and the actions that made it.
 */
function score(
  start: GameState,
  actions: ScoringAction[]
): {
  state: GameState
  plays: GumboPlay[]
  current: ReturnType<typeof foldCurrentPlay>
} {
  let state = start
  let segment: Segment = { setupBefore: setupOf(start), actions: [] }
  const plays: GumboPlay[] = []
  for (const action of actions) {
    const applied = applyAction(state, action)
    expect(applied.problems, JSON.stringify(action)).deep.equals([])
    const split = segmentAfter(state, action, applied, segment)
    for (const { play, segment: done } of split.finished)
      plays.push(foldPlay(applied.state, play, done))
    segment = split.current
    state = applied.state
  }
  return {
    state,
    plays,
    current: foldCurrentPlay(state, state.liveData.plays.currentPlay, segment)
  }
}

/** The scored game replayed from what it stored, which must fold the same. */
function replayed(
  start: GameState,
  rules: GameRulesForGame,
  scored: ReturnType<typeof score>
): GameState {
  const again = replayPlays(
    { plays: scored.plays, currentPlay: scored.current },
    { gamePk: 'g1', teams: TEAMS, setup: setupOf(start), rules }
  )
  expect(again.problems).deep.equals([])
  expect(again.state).deep.equals(scored.state)
  return again.state
}

type Json = Record<string, unknown>
const detailOf = (play: GumboPlay): Json =>
  (play.teamStation as { detail: Json }).detail
const eventsOf = (play: GumboPlay): Json[] =>
  (play.playEvents ?? []) as unknown as Json[]
const runnersOf = (play: GumboPlay): Json[] => play.runners ?? []

describe('a bunt where the rules allow none', function () {
  const withRunner = after(gameUnder(IPRIDE_C), ball, ball, ball, close)

  it('puts the batter out, the catcher’s putout, and holds the runners', function () {
    expect(bases(withRunner)).deep.equals([1, null, null])
    const hits = withRunner.liveData.linescore.teams.away.hits
    const out = after(withRunner, bunt, { type: 'result', eventType: 'single' })
    const play = currentPlay(out)
    expect(play.result.eventType).equals('field_out')
    expect(play.result.event).equals('Illegal Bunt')
    expect(play.source.teamstation.outcome).equals('Illegal Bunt')
    expect(play.source.teamstation.illegalBunt).equals(true)
    expect(play.source.teamstation.contactKind).equals('bunt')
    expect(outs(out)).equals(outs(withRunner) + 1)
    expect(bases(out)).deep.equals([1, null, null])
    expect(out.liveData.linescore.teams.away.hits).equals(hits)
    const batter = play.runners.find(runner => runner.details.runner.id === 2)!
    expect(batter.movement.isOut).equals(true)
    expect(batter.credits).deep.equals([
      {
        player: { id: CATCHER, fullName: 'Player 2' },
        credit: 'f_putout',
        position: 'C'
      }
    ])
    expect(play.runners.filter(runner => runner.movement.isOut)).length(1)

    const closed = after(out, close)
    const filed = closed.liveData.plays.allPlays.at(-1)!
    expect(filed.result.eventType).equals('field_out')
    expect(closed.liveData.linescore.offense.batter?.id).equals(3)
  })

  it('stores the batter’s out with the bunt it was, and replays it', function () {
    const start = gameUnder(IPRIDE_C)
    const scored = score(start, [
      ball,
      ball,
      ball,
      close,
      bunt,
      { type: 'result', eventType: 'single' },
      close
    ])
    const stored = scored.plays[1]
    expect(stored.result.eventType).equals('field_out')
    expect(gumboViolations(stored)).deep.equals([])
    const outsStored = runnersOf(stored).filter(
      runner => (runner.movement as Json).isOut === true
    )
    expect(outsStored).length(1)
    expect((outsStored[0].details as Json).runner).deep.include({ id: 2 })
    expect(outsStored[0].credits).deep.equals([
      {
        player: { id: CATCHER, fullName: 'Player 2' },
        position: {
          code: '2',
          name: 'Catcher',
          type: 'Catcher',
          abbreviation: 'C'
        },
        credit: 'f_putout'
      }
    ])
    const inPlay = eventsOf(stored).find(
      event => (event.details as Json).isInPlay === true
    )!
    expect(inPlay.hitData).deep.include({ trajectory: 'bunt_grounder' })
    expect(detailOf(stored)).include({
      illegalBunt: true,
      contactKind: 'bunt'
    })
    const again = replayed(start, IPRIDE_C, scored)
    expect(again.liveData.plays.allPlays[1]).deep.equals(
      scored.state.liveData.plays.allPlays[1]
    )
    expect(outs(again)).equals(1)
    expect(bases(again)).deep.equals([1, null, null])
  })

  it('is the same out whatever result was posted, and after the bunt’s own action', function () {
    for (const result of [
      { type: 'result', eventType: 'field_out' },
      { type: 'result', eventType: 'field_out', outBy: 'catch' },
      { type: 'result', eventType: 'fielders_choice' },
      { type: 'result', eventType: 'home_run' }
    ] as ScoringAction[]) {
      const play = currentPlay(after(withRunner, bunt, result))
      expect(play.result.event, JSON.stringify(result)).equals('Illegal Bunt')
      expect(play.result.eventType).equals('field_out')
      expect(play.runners.filter(runner => runner.movement.isOut)).length(1)
    }
  })

  it('gives the putout to the catcher’s place when nobody plays it', function () {
    const empty = after(gameUnder(IPRIDE_C, null), bunt, {
      type: 'result',
      eventType: 'single'
    })
    expect(empty.liveData.linescore.defense.C).equals(null)
    expect(currentPlay(empty).runners[0].credits).deep.equals([
      { credit: 'f_putout', position: 'C' }
    ])
  })

  it('still makes a sacrifice of a baseball bunt that moves a runner up', function () {
    const onFirst = after(game(), ball, ball, ball, ball, close)
    const sacrifice = after(
      onFirst,
      { type: 'ballInPlay', contact: 'bunt', fielder: 15, launchAngle: -10 },
      { type: 'result', eventType: 'field_out', advance: 'ground' },
      {
        type: 'runnerMovement',
        runner: 2,
        to: '1B',
        out: true,
        fielders: [15, 12]
      },
      close
    )
    expect(sacrifice.liveData.plays.allPlays.at(-1)!.result.eventType).equals(
      'sac_bunt'
    )
    expect(bases(sacrifice)).deep.equals([null, 1, null])
  })
})

describe('a hit batter counted as a ball or a strike', function () {
  it('counts a ball, or a strike in his zone, and the appearance goes on', function () {
    const start = gameUnder(IPRIDE_C)
    const hit = after(start, hitBatter())
    expect(count(hit)).equals('2-1')
    expect(hit.pending).equals(null)
    expect(currentPlay(hit).matchup.batter.id).equals(1)
    expect(currentPlay(hit).playEvents.at(-1)!.details.code).equals('B')
    expect(currentPlay(hit).result.eventType).equals('')
    const inZone = after(start, hitBatter(true))
    expect(count(inZone)).equals('1-2')
    expect(currentPlay(inZone).playEvents.at(-1)!.details.code).equals('C')
    expect(count(after(start, hitBatter(false)))).equals('2-1')
  })

  it('walks the batter on ball four and strikes him out on strike three', function () {
    const walked = after(gameUnder(IPRIDE_C), ball, ball, hitBatter())
    expect(walked.pending?.outcome).equals('Walk')
    const out = after(gameUnder(IPRIDE_C), strike, hitBatter(true))
    expect(out.pending?.outcome).equals('Strikeout')
    expect(outs(out)).equals(1)
  })

  it('stores ordinary pitches, keeps the zone in the record, and replays it', function () {
    const start = gameUnder(IPRIDE_C)
    const inZone = hitBatter(true)
    const scored = score(start, [hitBatter(), inZone, ball, hitBatter(), close])
    const stored = scored.plays[0]
    expect(stored.result.eventType).equals('walk')
    expect(gumboViolations(stored)).deep.equals([])
    const pitches = eventsOf(stored).filter(event => event.isPitch === true)
    expect(
      pitches.map(event => {
        const details = event.details as Json
        return [details.code, details.isBall, details.isStrike]
      })
    ).deep.equals([
      ['B', true, false],
      ['C', false, true],
      ['B', true, false],
      ['B', true, false]
    ])
    expect(pitches.map(event => (event.details as Json).code)).not.includes('H')
    expect(storedRecordOf(stored)!.actions).deep.includes(inZone)
    replayed(start, IPRIDE_C, scored)
  })

  it('awards first base where the rules award it', function () {
    for (const state of [
      game(),
      gameUnder(rulesFor('ipride.C', { hitBatter: 'awardUnlessNoAttempt' }))
    ]) {
      const awarded = after(state, hitBatter(true))
      expect(awarded.pending?.outcome).equals('Walk')
      expect(currentPlay(awarded).result.eventType).equals('hit_by_pitch')
      expect(bases(awarded)).deep.equals([1, null, null])
    }
  })
})

describe('a batter hit by his own ball', function () {
  it('is a strike below two strikes', function () {
    expect(count(after(gameUnder(IPRIDE_C), pitch('U')))).equals('1-2')
    expect(count(after(game(), pitch('U')))).equals('0-1')
  })

  it('strikes the batter out with two strikes where the rules say so', function () {
    const start = gameUnder(FOUL_OUT)
    const scored = score(start, [strike, pitch('U'), close])
    const out = scored.state.liveData.plays.allPlays[0]
    expect(out.result.eventType).equals('strikeout')
    expect(out.source.teamstation.ownBall).equals(true)
    expect(out.source.teamstation).not.have.property('foulOut')
    const stored = scored.plays[0]
    expect(gumboViolations(stored)).deep.equals([])
    expect(detailOf(stored)).include({ ownBall: true })
    expect(detailOf(stored)).not.have.property('foulOut')
    replayed(start, FOUL_OUT, scored)
  })

  it('is a foul with two strikes where the rules do not strike him out', function () {
    const twoStrikes = after(game(), strike, strike, pitch('U'))
    expect(count(twoStrikes)).equals('0-2')
    expect(outs(twoStrikes)).equals(0)
    const courtesy = after(
      gameUnder(rulesFor('ipride.C', { ownBallStrikeWithTwoStrikes: false })),
      strike,
      pitch('U')
    )
    expect(outs(courtesy)).equals(0)
    expect(courtesy.liveData.linescore.courtesyFoulsUsed).equals(1)
    const foulOut = after(
      gameUnder(
        rulesFor('usaSoftball.slowpitch.mens.C', {
          ownBallStrikeWithTwoStrikes: false
        })
      ),
      strike,
      pitch('U')
    )
    expect(outs(foulOut)).equals(1)
    expect(currentPlay(foulOut).source.teamstation.foulOut).equals(true)
    expect(currentPlay(foulOut).source.teamstation).not.have.property('ownBall')
  })
})

describe('a play the game holds, cleaned', function () {
  it('keeps the rule details it has, refuses one of the wrong kind, and writes none it lacks', function () {
    const scored = score(gameUnder(FOUL_OUT), [strike, pitch('U'), close])
    const play = scored.state.liveData.plays.allPlays[0]
    const raw = JSON.parse(JSON.stringify(play)) as {
      source: { teamstation: Record<string, unknown> }
    }
    raw.source.teamstation.halfEndedBy = 'homeRunLimit'
    raw.source.teamstation.outsAdded = 2
    const cleaned = asGamePlay(raw)
    expect(cleaned.source.teamstation).include({
      ownBall: true,
      halfEndedBy: 'homeRunLimit',
      outsAdded: 2
    })
    for (const key of ['foulOut', 'illegalBunt'])
      expect(cleaned.source.teamstation).not.have.property(key)
    for (const [key, wrong] of [
      ['foulOut', 'yes'],
      ['ownBall', 1],
      ['illegalBunt', 'no'],
      ['halfEndedBy', 'mercy'],
      ['outsAdded', '2']
    ] as const)
      expect(() =>
        asGamePlay({
          ...raw,
          source: {
            ...raw.source,
            teamstation: { ...raw.source.teamstation, [key]: wrong }
          }
        })
      ).throws()
    const plain = after(game(), strike)
    expect(
      Object.keys(currentPlay(plain).source.teamstation).filter(key =>
        [
          'foulOut',
          'ownBall',
          'illegalBunt',
          'halfEndedBy',
          'outsAdded'
        ].includes(key)
      )
    ).deep.equals([])
  })
})

describe('an illegal pitch', function () {
  const PENALTIES = [
    'ballAndAdvance',
    'ballOnly',
    'ballUnlessSwung',
    'managerChoice'
  ] as const
  const advances = (penalty: (typeof PENALTIES)[number]): boolean =>
    penalty === 'ballAndAdvance' || penalty === 'managerChoice'

  for (const penalty of PENALTIES) {
    const rules = rulesFor('ipride.C', { illegalPitchPenalty: penalty })

    it(`adds a ball with nobody on (${penalty})`, function () {
      const start = gameUnder(rules)
      const thrown = after(start, illegalPitch)
      const events = currentPlay(thrown).playEvents
      expect(events.map(event => [event.type, event.details.code])).deep.equals(
        [
          ['action', 'illegal_pitch'],
          ['pitch', 'B']
        ]
      )
      expect(events[0].player.id).equals(PITCHER)
      expect(count(thrown)).equals('2-1')
      expect(thrown.liveData.boxscore.teams.home.pitchCounts[PITCHER]).equals(1)
      expect(thrown.pending).equals(null)
    })

    it(`moves the runners as the penalty says, then adds the ball (${penalty})`, function () {
      const start = gameUnder(rules)
      const corners = after(start, ...cornersFrom(start))
      expect(bases(corners)).deep.equals([2, null, 1])
      const pitched = corners.liveData.boxscore.teams.home.pitchCounts[PITCHER]
      const thrown = after(corners, illegalPitch)
      expect(count(thrown)).equals('2-1')
      expect(thrown.pending).equals(null)
      expect(thrown.liveData.boxscore.teams.home.pitchCounts[PITCHER]).equals(
        pitched + 1
      )
      const play = currentPlay(thrown)
      if (advances(penalty)) {
        expect(bases(thrown)).deep.equals([null, 2, null])
        expect(runs(thrown)).equals(runs(corners) + 1)
        const scored = play.runners.find(
          runner => runner.movement.runScored === true
        )!
        expect(scored.details.runner.id).equals(1)
        expect(scored.details.movementReason).equals('Illegal Pitch')
        expect(scored.details.rbi).equals(false)
        expect(scored.details.earned).equals(true)
        expect(play.result.rbi).equals(0)
        // The runners moved before the ball was thrown.
        expect(play.playEvents.at(-1)!.details.code).equals('B')
      } else {
        expect(bases(thrown)).deep.equals([2, null, 1])
        expect(runs(thrown)).equals(runs(corners))
        expect(play.runners).deep.equals([])
      }
    })

    it(`walks the batter on ball four (${penalty})`, function () {
      const walked = after(gameUnder(rules), ball, ball, illegalPitch)
      expect(walked.pending?.outcome).equals('Walk')
      expect(bases(walked)).deep.equals([1, null, null])
    })
  }

  it('stores the pitcher’s illegal pitch, the runners it moved, and replays it', function () {
    const rules = rulesFor('ipride.C', {
      illegalPitchPenalty: 'ballAndAdvance'
    })
    const start = gameUnder(rules)
    const scored = score(start, [
      ...cornersFrom(start),
      illegalPitch,
      ball,
      ball,
      close
    ])
    const stored = scored.plays[2]
    expect(gumboViolations(stored)).deep.equals([])
    const action = eventsOf(stored).find(event => event.type === 'action')!
    const details = action.details as Json
    expect(details.eventType).equals('illegal_pitch')
    expect(action.isBaseRunningPlay).equals(true)
    expect(details.description).equals(
      'Illegal pitch by Player 1. Player 2 to 2nd. Player 1 scores.'
    )
    expect(action.said).deep.equals({
      kind: 'action',
      eventType: 'illegal_pitch',
      lead: { player: PITCHER, role: 'pitcher' }
    })
    expect(
      saidFromDescription(stored, { ...action, said: undefined })
    ).deep.equals({
      said: {
        kind: 'action',
        eventType: 'illegal_pitch',
        lead: { player: PITCHER, role: 'pitcher' }
      },
      reproduced: true
    })
    const moved = runnersOf(stored).filter(
      runner => (runner.details as Json).eventType === 'illegal_pitch'
    )
    expect(moved).length(2)
    for (const runner of moved)
      expect((runner.details as Json).movementReason).equals('r_adv_play')
    replayed(start, rules, scored)
  })

  it('does not mark an illegal pitch that moved nobody as base running', function () {
    const rules = rulesFor('ipride.C', { illegalPitchPenalty: 'ballOnly' })
    const start = gameUnder(rules)
    const scored = score(start, [illegalPitch, ball, ball, close])
    const stored = scored.plays[0]
    expect(gumboViolations(stored)).deep.equals([])
    const action = eventsOf(stored).find(event => event.type === 'action')!
    expect((action.details as Json).eventType).equals('illegal_pitch')
    expect(action).not.have.property('isBaseRunningPlay')
    replayed(start, rules, scored)
  })
})

describe('a play the rules turn off, posted anyway', function () {
  it('is ruled out of the menu, and still applies', function () {
    const softball = after(gameUnder(IPRIDE_C), ball, ball, ball, close)
    expect(moreEligibility(softball, 'Balk')).equals(RULED_OUT)
    expect(bases(softball)).deep.equals([1, null, null])
    const balked = after(softball, { type: 'batteryEvent', kind: 'balk' })
    expect(bases(balked)).deep.equals([null, 1, null])
    const stolen = after(softball, {
      type: 'baseRunning',
      kind: 'steal',
      runner: 1,
      to: '2B'
    })
    expect(bases(stolen)).deep.equals([null, 1, null])

    const baseball = after(game(), ball, ball, ball, ball, close)
    expect(moreEligibility(baseball, 'Illegal Pitch')).equals(RULED_OUT)
    const thrown = after(baseball, illegalPitch)
    expect(bases(thrown)).deep.equals([null, 1, null])
    expect(count(thrown)).equals('1-0')
  })
})
