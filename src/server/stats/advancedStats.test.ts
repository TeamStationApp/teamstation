import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type AdvancedBatting,
  type AdvancedPitching,
  advancedPitchingRates,
  emptyAdvancedStats
} from '../../common/advancedStats'
import { startCountOf } from '../../common/gameRules/play'
import type { GumboPlay } from '../../common/gumboPlay'
import type { ScoringAction } from '../../common/scoring/actions'
import { foldPlay } from '../../common/scoring/gumbo'
import { freshGame } from '../../common/scoring/lineup'
import { carriedScore } from '../../common/scoring/reopenEffect'
import { setupOf } from '../../common/scoring/state'
import {
  type EventType,
  game,
  type Move,
  type Pa
} from '../../test/advancedGames'
import { playersOf } from '../../test/fixtureGames'
import {
  after as played,
  closed,
  game as rosteredGame,
  TEAMS
} from '../../test/scoringGames'
import { gameOf, usaSoftball } from '../../test/softballRules'
import type { CountingRules } from './advancedStats'
import { type ExpandedGameLine, expandedGameStatLines } from './expandedStats'

const teams = { homeTeamId: 'home', awayTeamId: 'away' }
const known = new Set(Array.from({ length: 30 }, (_, i) => i + 1))
const HARD: CountingRules = {
  fenceDistanceFt: 300,
  hardHitMph: 50,
  startStrikes: 0
}

function linesOf(
  plays: GumboPlay[],
  counting: CountingRules | undefined = HARD
): Map<number, ExpandedGameLine> {
  const result = expandedGameStatLines(plays, teams, known, undefined, counting)
  if (result.kind !== 'lines') throw new Error(result.detail)
  return new Map(result.lines.map(line => [line.gumboId, line]))
}
const batting = (plays: GumboPlay[], id = 1): AdvancedBatting =>
  linesOf(plays).get(id)!.advanced!.batting
const pitching = (plays: GumboPlay[], id = 11): AdvancedPitching =>
  linesOf(plays).get(id)!.advanced!.pitching

const GROUND = { trajectory: 'ground_ball', location: '6' }
const LINE = { trajectory: 'line_drive', location: '8' }
const FLY = { trajectory: 'fly_ball', location: '8' }

/** A fly out on the first pitch. */
const flyOut: Pa = { type: 'field_out', pitches: 'X', hit: FLY }
const single: Pa = { type: 'single', pitches: 'D', hit: GROUND }
const strikeout: Pa = { type: 'strikeout', pitches: 'CCS' }
const walk: Pa = { type: 'walk', pitches: 'BBBB' }
/** Two walks in a row: batter `first` on second, and the next on first. */
const twoWalks = (first = 1): Pa[] => [
  walk,
  { ...walk, moves: [[first, '1B', '2B']] }
]

describe('LBFP, the pitch count at the last batter’s first pitch', function () {
  const lbfp = (plays: GumboPlay[], id = 11): Array<number | null> => {
    const { extra } = linesOf(plays).get(id)!
    return [extra.pitches, extra.lbfp]
  }

  it('is the pitch count itself after a one-pitch last batter, and five less after a six-pitch one', function () {
    expect(lbfp(game([[strikeout, flyOut]]))).deep.equals([4, 4])
    expect(
      lbfp(game([[strikeout, { ...flyOut, pitches: 'BBCFFX' }]]))
    ).deep.equals([9, 4])
  })

  it('counts each man’s own pitches when a reliever takes over an at-bat', function () {
    const plays = game([
      [strikeout, { type: 'strikeout', pitcher: 12, pitches: 'BC|CS' }]
    ])
    expect(lbfp(plays, 11)).deep.equals([5, 4])
    expect(lbfp(plays, 12)).deep.equals([2, 1])
  })

  it('counts an at-bat a caught stealing ended', function () {
    expect(
      lbfp(
        game([
          [
            single,
            {
              type: 'caught_stealing_2b',
              pitches: 'BC',
              to: null,
              moves: [[1, '1B', 'out']]
            }
          ]
        ])
      )
    ).deep.equals([3, 2])
  })

  it('passes over a declared intentional walk, and pitches that were none', function () {
    expect(
      lbfp(game([[strikeout, { type: 'intent_walk', pitches: '' }]]))
    ).deep.equals([3, 1])
    expect(
      lbfp(
        game([[strikeout, { ...flyOut, pitches: ['B', 'VP', '1', 'AC', 'X'] }]])
      )
    ).deep.equals([5, 4])
  })

  it('is unknown without the pitches, and for a pitcher who threw none', function () {
    expect(lbfp(game([[strikeout, { ...flyOut, pitches: null }]]))).deep.equals(
      [null, null]
    )
    expect(
      lbfp(
        game([
          [strikeout, { type: 'intent_walk', pitcher: 12, pitches: ['|'] }]
        ]),
        12
      )
    ).deep.equals([0, null])
  })

  it('is unknown once one plate appearance has no pitch recorded, a missing list or an empty one', function () {
    for (const pitches of [null, '']) {
      const bare: Pa = { ...flyOut, pitches }
      const known = pitches == null ? null : 3
      // His last batter's are missing: it is not the batter's before him.
      expect(lbfp(game([[strikeout, bare]]))).deep.equals([known, null])
      // An earlier batter's are: his count up to the last one is too low.
      expect(lbfp(game([[bare, strikeout]]))).deep.equals([known, null])
      expect(lbfp(game([[bare, bare]]))).deep.equals([
        pitches == null ? null : 0,
        null
      ])
    }
    // The man he relieved keeps his own, and so does the man after.
    const plays = game([
      [
        strikeout,
        { ...flyOut, pitcher: 12, pitches: '' },
        { ...strikeout, pitcher: 13 }
      ]
    ])
    expect([11, 12, 13].map(id => lbfp(plays, id)[1])).deep.equals([1, null, 1])
  })

  it('is counted without the advanced counts, which are then not', function () {
    const plays = game([[strikeout, flyOut]])
    const { extra } = linesOf(plays, undefined).get(11)!
    const result = expandedGameStatLines(plays, teams, known)
    if (result.kind !== 'lines') throw new Error(result.detail)
    expect(extra.lbfp).equals(4)
    for (const line of result.lines) {
      expect(line.advanced).equals(null)
      expect(line.extra.lbfp).equals(line.gumboId === 11 ? 4 : null)
    }
  })
})

describe('advanced batting', function () {
  /** One plate appearance's own counts, with nobody on. */
  const alone = (pa: Pa): AdvancedBatting => batting(game([[pa]]))

  it('counts a quality at-bat for each criterion alone', function () {
    const cases: Array<[string, Pa]> = [
      ['three pitches after two strikes', { ...flyOut, pitches: 'CCFFX' }],
      ['six pitches', { ...flyOut, pitches: 'BBBCCX' }],
      ['an extra-base hit', { type: 'double', pitches: 'D', hit: FLY }],
      ['a hard hit ball', { ...flyOut, hit: LINE }],
      ['a walk', walk],
      ['an intentional walk', { type: 'intent_walk', pitches: '' }],
      [
        'a sacrifice bunt',
        {
          type: 'sac_bunt',
          pitches: 'X',
          hit: { trajectory: 'bunt_grounder', location: '1' }
        }
      ],
      ['a sacrifice fly', { type: 'sac_fly', pitches: 'X', hit: FLY }]
    ]
    for (const [name, pa] of cases) expect(alone(pa).qab, name).equals(1)
  })

  it('counts one that meets two criteria once, and one that meets none not at all', function () {
    expect(
      alone({ type: 'home_run', pitches: 'BBBCCFFE', hit: LINE })
    ).deep.include({ qab: 1, pitchedQab: 1, pitchedPa: 1 })
    for (const pa of [
      flyOut,
      single,
      strikeout,
      { type: 'hit_by_pitch', pitches: 'H' } satisfies Pa,
      { ...flyOut, pitches: 'BBCCX' }
    ])
      expect(alone(pa).qab, pa.type).equals(0)
  })

  it('counts a walk without pitches as quality, but not among those with them', function () {
    expect(alone({ ...walk, pitches: null })).deep.include({
      qab: 1,
      pitchedPa: 0,
      pitchedQab: 0,
      ps: 0
    })
  })

  it('counts six pitches or more, not five', function () {
    expect(alone({ ...flyOut, pitches: 'BBCCX' })).deep.include({
      ps: 5,
      sixPitch: 0
    })
    expect(alone({ ...flyOut, pitches: 'BBBCCX' })).deep.include({
      ps: 6,
      sixPitch: 1
    })
  })

  it('counts three pitches after two strikes, fouls included, not two', function () {
    expect(alone({ ...flyOut, pitches: 'CFFX' }).twoStrikeThree).equals(0)
    expect(alone({ ...flyOut, pitches: 'CFFBX' }).twoStrikeThree).equals(1)
    expect(alone({ ...flyOut, pitches: 'CCFFX' }).twoStrikeThree).equals(1)
    // The count the record gives is believed: the second C was overturned.
    expect(
      alone({ ...flyOut, pitches: 'CCFFX', strikes: [1, 1, 2, 2, 2] })
        .twoStrikeThree
    ).equals(0)
  })

  it('counts runners left on by an out of his, and by nothing else', function () {
    const lob = (pa: Pa, before = twoWalks()): number =>
      batting(game([[...before, pa]]), before.length + 1).lob
    expect(lob(strikeout)).equals(2)
    // The third out leaves them too.
    expect(lob(strikeout, [flyOut, flyOut, ...twoWalks(3)])).equals(2)
    // On a fielder's choice he is on base himself, and is not one of them.
    expect(
      lob({
        type: 'fielders_choice',
        pitches: 'X',
        hit: GROUND,
        moves: [
          [2, '1B', 'out'],
          [1, '2B', '3B']
        ]
      })
    ).equals(1)
    expect(
      lob({
        ...single,
        moves: [
          [1, '2B', '3B'],
          [2, '1B', '2B']
        ]
      })
    ).equals(0)
    // A runner thrown out on a hit is not the batter's out.
    expect(
      lob({
        ...single,
        moves: [
          [1, '2B', 'out'],
          [2, '1B', '2B']
        ]
      })
    ).equals(0)
    // Nor is one caught stealing before he walked.
    expect(
      lob({ type: 'walk', pitches: 'BBBB', moves: [[1, '2B', 'out', 1]] })
    ).equals(0)
  })

  it('counts a placed runner once, wherever the play took him', function () {
    const placed: Move = [9, null, '2B', 0]
    const lob = (pa: Pa, ...moves: Move[]): number =>
      batting(game([[{ ...pa, moves: [placed, ...moves] }]])).lob
    const ground: Pa = { type: 'field_out', pitches: 'BX', hit: GROUND }
    expect(lob(ground)).equals(1)
    // Stolen before the result, and taken on it.
    expect(lob(strikeout, [9, '2B', '3B', 1])).equals(1)
    expect(lob(ground, [9, '2B', '3B', 1])).equals(1)
    expect(lob(ground, [9, '2B', 'score', 1])).equals(0)
    expect(lob(ground, [9, '2B', 'out', 1])).equals(0)
  })

  it('takes no out from a batter safe on an error, though another runner is put out', function () {
    const onTwo: Move[] = [
      [1, '2B', 'out'],
      [2, '1B', '2B']
    ]
    for (const [type, outs] of [
      ['field_error', 0],
      ['single', 0],
      ['fielders_choice', 1]
    ] as const) {
      const plays = game([
        [...twoWalks(), { type, pitches: 'X', hit: GROUND, moves: onTwo }]
      ])
      expect(batting(plays, 3).lob, type).equals(outs)
      expect(pitching(plays).groundOuts, type).equals(outs)
    }
  })

  it('counts runs batted in with two out, not with one', function () {
    const triple: Pa = { type: 'triple', pitches: 'D', hit: FLY }
    const scored = (outs: Pa[]): number =>
      batting(
        game([
          [
            ...outs,
            triple,
            { ...single, moves: [[outs.length + 1, '3B', 'score']] }
          ]
        ]),
        outs.length + 2
      ).twoOutRbi
    expect(scored([flyOut, flyOut])).equals(1)
    expect(scored([flyOut])).equals(0)
  })

  it('counts them with a second out made during his plate appearance, not by its result', function () {
    // Batters 2 and 3 are on third and first with one out as he comes up.
    const rbi = (pa: Pa): number =>
      batting(
        game([
          [
            flyOut,
            { type: 'triple', pitches: 'D', hit: FLY },
            single,
            { ...pa, pitches: 'BCX' }
          ]
        ]),
        4
      ).twoOutRbi
    const home: Move = [2, '3B', 'score']
    expect(rbi({ ...single, moves: [[3, '1B', 'out', 1], home] })).equals(1)
    // Caught on the pitch he hit, or as he hit it: there was one out.
    expect(rbi({ ...single, moves: [[3, '1B', 'out', 2], home] })).equals(0)
    expect(rbi({ type: 'sac_fly', pitches: null, moves: [home] })).equals(0)
  })

  it('counts double and triple plays he grounded into, not ones in the air', function () {
    const into = (type: EventType, hit: Record<string, unknown>): number[] => {
      const { gidp, gitp } = batting(
        game([
          [
            ...twoWalks(),
            {
              type,
              pitches: 'X',
              hit,
              moves: type.includes('triple')
                ? [
                    [1, '2B', 'out'],
                    [2, '1B', 'out']
                  ]
                : [
                    [2, '1B', 'out'],
                    [1, '2B', '3B']
                  ]
            }
          ]
        ]),
        3
      )
      return [gidp, gitp]
    }
    expect(into('grounded_into_double_play', GROUND)).deep.equals([1, 0])
    expect(into('double_play', GROUND)).deep.equals([1, 0])
    expect(into('double_play', LINE)).deep.equals([0, 0])
    expect(into('double_play', FLY)).deep.equals([0, 0])
    expect(into('grounded_into_triple_play', GROUND)).deep.equals([0, 1])
    expect(into('triple_play', GROUND)).deep.equals([0, 1])
    expect(into('triple_play', LINE)).deep.equals([0, 0])
  })

  it('counts each kind of batted ball, and the hard hit among the known', function () {
    const plays = game([
      [
        { ...single, batter: 1, hit: GROUND },
        { ...single, batter: 1, hit: LINE, moves: [[1, '1B', 'out']] },
        { ...flyOut, batter: 1 },
        // No fielder and no distance: how hard is unknown.
        { ...flyOut, batter: 1, hit: { trajectory: 'ground_ball' } }
      ],
      [],
      [{ ...flyOut, batter: 1, hit: {} }]
    ])
    expect(batting(plays)).deep.include({
      battedBalls: 4,
      gb: 2,
      ld: 1,
      fb: 1,
      hardKnown: 3,
      hhb: 1
    })
  })

  it('counts interference as a plate appearance that left nobody on', function () {
    const plays = game([
      [
        walk,
        {
          type: 'catcher_interf',
          pitches: 'B',
          moves: [[1, '1B', '2B']]
        }
      ]
    ])
    expect(batting(plays, 2)).deep.include({
      pitchedPa: 1,
      ps: 1,
      qab: 0,
      lob: 0
    })
  })

  it('gives a pinch hitter’s two-strike strikeout to the man he replaced', function () {
    const [play] = game([[{ ...strikeout, batter: 2 }]])
    play.playEvents = [
      { index: 0, isPitch: true, details: { call: { code: 'C' } } },
      { index: 1, isPitch: true, details: { call: { code: 'C' } } },
      {
        index: 2,
        isPitch: false,
        details: { eventType: 'offensive_substitution' },
        count: { strikes: 2 },
        player: { id: 2 },
        replacedPlayer: { id: 1 }
      },
      { index: 3, isPitch: true, details: { call: { code: 'S' } } }
    ]
    expect(batting([play], 1)).deep.include({ pitchedPa: 1, ps: 3 })
    expect(linesOf([play]).get(2)?.advanced?.batting.pitchedPa ?? 0).equals(0)
  })
})

describe('advanced pitching', function () {
  const out = (pitches: string): Pa => ({ ...flyOut, pitches })

  it('counts a half-inning of 13 pitches as short, not one of 14', function () {
    expect(
      pitching(game([[out('BBCCX'), out('BBCX'), out('BBCX')]]))
    ).deep.include({
      shortInnings: 1,
      cleanInnings: 1,
      noWalkInnings: 1,
      leadoffOut: 1,
      firstTwoOut: 1,
      pitchedBf: 3,
      bfPitches: 13,
      ipPitches: 13,
      ipOuts: 3
    })
    expect(
      pitching(game([[out('BBCCX'), out('BBCCX'), out('BBCX')]]))
    ).deep.include({ shortInnings: 0, cleanInnings: 1, ipPitches: 14 })
  })

  it('counts no whole inning for a pitcher who came in during it', function () {
    const plays = game([
      [flyOut, flyOut, { ...flyOut, pitcher: 12, pitches: '|X' }]
    ])
    const none = { shortInnings: 0, cleanInnings: 0, noWalkInnings: 0 }
    expect(pitching(plays, 11)).deep.include({
      ...none,
      leadoffOut: 1,
      firstTwoOut: 1
    })
    expect(pitching(plays, 12)).deep.include({
      ...none,
      leadoffOut: 0,
      firstTwoOut: 0
    })
    // The second batter was another man's: neither had the first two.
    const split = game([[flyOut, { ...flyOut, pitcher: 12, pitches: '|X' }]])
    for (const id of [11, 12]) expect(pitching(split, id).firstTwoOut).equals(0)
  })

  it('counts no whole inning when it ended before three outs', function () {
    const plays = game([
      [flyOut],
      [flyOut, { type: 'home_run', pitches: 'E', hit: FLY }]
    ])
    expect(pitching(plays, 1)).deep.include({
      leadoffOut: 1,
      firstTwoOut: 0,
      shortInnings: 0,
      cleanInnings: 0,
      noWalkInnings: 0
    })
  })

  it('counts an inning with a baserunner as no 1-2-3, whether or not he was put out', function () {
    expect(
      pitching(
        game([
          [
            single,
            {
              type: 'grounded_into_double_play',
              pitches: 'X',
              hit: GROUND,
              moves: [[1, '1B', 'out']]
            },
            flyOut
          ]
        ])
      )
    ).deep.include({
      leadoffOut: 0,
      cleanInnings: 0,
      shortInnings: 1,
      noWalkInnings: 1
    })
    expect(
      pitching(game([[walk, strikeout, strikeout, strikeout]]))
    ).deep.include({ shortInnings: 1, noWalkInnings: 0 })
  })

  it('leaves a half with a plate appearance of unknown pitches out of the short ones', function () {
    expect(
      pitching(game([[flyOut, { ...flyOut, pitches: null }, flyOut]]))
    ).deep.include({
      shortInnings: 0,
      cleanInnings: 1,
      pitchedBf: 2,
      ipPitches: 0,
      ipOuts: 0
    })
    // A declared walk throws none, so the count is still exact, unless its
    // events are missing, with whatever was thrown before it was declared.
    for (const [pitches, short] of [
      ['', 1],
      [null, 0]
    ] as const)
      expect(
        pitching(
          game([[{ type: 'intent_walk', pitches }, flyOut, flyOut, flyOut]])
        ).shortInnings
      ).equals(short)
  })

  it('leaves out of the short ones a half whose last at-bat, cut short, has no list of its pitches', function () {
    const shortWith = (pitches: string | null): number =>
      pitching(
        game([
          [
            single,
            flyOut,
            flyOut,
            {
              type: 'caught_stealing_2b',
              pitches,
              to: null,
              moves: [[1, '1B', 'out']]
            }
          ]
        ])
      ).shortInnings
    expect(shortWith('BC')).equals(1)
    expect(shortWith('')).equals(1)
    expect(shortWith(null)).equals(0)
  })

  it('counts his pitches and outs toward P/IP only where every batter’s pitches are recorded', function () {
    const ofIp = (half: Pa[], id = 11): number[] => {
      const { ipPitches, ipOuts } = pitching(game([half]), id)
      return [ipPitches, ipOuts]
    }
    expect(ofIp([strikeout, flyOut, flyOut])).deep.equals([5, 3])
    // Every list missing or empty, or one of them, is a game it knows no
    // P/IP of: neither its outs nor the pitches it has count.
    for (const pitches of [null, '']) {
      const bare: Pa = { ...flyOut, pitches }
      expect(ofIp([bare, bare, bare]), 'all').deep.equals([0, 0])
      expect(ofIp([strikeout, bare, flyOut]), 'one').deep.equals([0, 0])
    }
    // A declared walk throws none, so it hides none.
    expect(
      ofIp([strikeout, { type: 'intent_walk', pitches: '' }, flyOut, flyOut])
    ).deep.equals([5, 3])
    // His reliever's batter has none: only the reliever's are unknown.
    const relieved = [
      { ...strikeout, pitcher: 11 },
      { ...flyOut, pitcher: 12, pitches: '' }
    ]
    expect(ofIp(relieved, 11)).deep.equals([3, 1])
    expect(ofIp(relieved, 12)).deep.equals([0, 0])
  })

  it('counts batters done in three pitches or fewer', function () {
    expect(pitching(game([[strikeout, out('BBBX'), single]]))).deep.include({
      pitchedBf: 3,
      threePitchBf: 2,
      bfPitches: 8
    })
  })

  it('follows a walked batter home, by a pinch runner too, and not past a force', function () {
    const driven = (runner: number): Pa[] => [
      { ...single, moves: [[runner, '1B', '3B']] },
      {
        ...single,
        moves: [
          [runner, '3B', 'score'],
          [2, '1B', '2B']
        ]
      }
    ]
    const scored = { walksScored: 1, leadoffWalks: 1, leadoffWalksScored: 1 }
    expect(pitching(game([[walk, ...driven(1)]]))).deep.include(scored)
    expect(pitching(game([[walk, ...driven(20)]]))).deep.include(scored)
    expect(
      pitching(
        game([
          [
            walk,
            {
              type: 'fielders_choice',
              pitches: 'X',
              hit: GROUND,
              moves: [[1, '1B', 'out']]
            },
            {
              type: 'home_run',
              pitches: 'E',
              hit: FLY,
              moves: [[2, '1B', 'score']]
            }
          ]
        ])
      )
    ).deep.include({ walksScored: 0, leadoffWalks: 1, leadoffWalksScored: 0 })
    // One walked later in the half did not lead it off.
    expect(
      pitching(
        game([
          [
            flyOut,
            walk,
            {
              type: 'home_run',
              pitches: 'E',
              hit: FLY,
              moves: [[2, '1B', 'score']]
            }
          ]
        ])
      )
    ).deep.include({ walksScored: 1, leadoffWalks: 0, leadoffWalksScored: 0 })
  })

  it('counts a walked batter’s run to the man who walked him', function () {
    const plays = game([
      [
        walk,
        {
          type: 'home_run',
          pitcher: 12,
          pitches: '|E',
          hit: FLY,
          moves: [[1, '1B', 'score']]
        }
      ]
    ])
    expect(pitching(plays, 11)).deep.include({
      walksScored: 1,
      leadoffWalksScored: 1
    })
    expect(pitching(plays, 12).walksScored).equals(0)
  })

  it('splits first-pitch strikes by how the plate appearance ended', function () {
    expect(
      pitching(
        game([
          [
            strikeout,
            { ...walk, pitches: 'CBBBB' },
            single,
            { ...single, type: 'field_error' },
            out('BX')
          ]
        ])
      )
    ).deep.include({
      firstPitchKnown: 5,
      fps: 4,
      fpsOut: 1,
      fpsWalk: 1,
      fpsHit: 1
    })
  })

  it('gives a first pitch, and what it led to, to the man who threw it', function () {
    const plays = game([[flyOut, { ...flyOut, pitcher: 12, pitches: 'C|BX' }]])
    expect(pitching(plays, 11)).deep.include({
      firstPitchKnown: 2,
      fps: 2,
      fpsOut: 2
    })
    expect(pitching(plays, 12)).deep.include({
      firstPitchKnown: 0,
      fps: 0,
      fpsOut: 0,
      pitchedBf: 1,
      bfPitches: 2
    })
  })

  it('counts misses among the pitches it knows a swing of', function () {
    expect(
      pitching(game([[{ type: 'strikeout', pitches: 'CKBS' }]]))
    ).deep.include({ swingKnown: 3, swingMisses: 1 })
  })

  it('counts balls in play against him, by kind and by out', function () {
    expect(
      pitching(
        game([
          [
            { ...flyOut, hit: GROUND },
            { ...flyOut, hit: LINE },
            single,
            {
              type: 'home_run',
              pitches: 'E',
              hit: FLY,
              moves: [[3, '1B', 'score']]
            },
            { type: 'triple', pitches: 'D', hit: LINE },
            {
              type: 'sac_fly',
              pitches: 'X',
              hit: FLY,
              moves: [[5, '3B', 'score']]
            }
          ]
        ])
      )
    ).deep.include({
      battedBalls: 6,
      gb: 2,
      ld: 2,
      fb: 2,
      hardKnown: 6,
      hhb: 2,
      groundOuts: 1,
      airOuts: 2,
      // Two hits but the home run; four other at-bats, and the fly.
      babipHits: 2,
      babipBalls: 5
    })
  })

  it('charges nobody unknown', function () {
    const plays = game([[flyOut, walk]])
    for (const play of plays) play.matchup!.pitcher = { fullName: 'Someone' }
    expect(linesOf(plays).has(11)).equals(false)
    expect(batting(plays, 1).pitchedPa).equals(1)
  })
})

describe('with a runner in scoring position', function () {
  const triple: Pa = { type: 'triple', pitches: 'D', hit: FLY }
  const double: Pa = { type: 'double', pitches: 'D', hit: FLY }

  it('is any with a man on second or third as it ended, and no other', function () {
    const risp = (before: Pa[]): number =>
      batting(game([[...before, strikeout]]), before.length + 1).risp.pa
    expect(risp([])).equals(0)
    expect(risp([single])).equals(0)
    expect(risp([double])).equals(1)
    expect(risp([triple])).equals(1)
    expect(risp([triple, { ...double, moves: [] }])).equals(1)
    const forced = (runners: number): Move[] =>
      runners === 1
        ? [[1, '1B', '2B']]
        : [
            [1, '2B', '3B'],
            [2, '1B', '2B']
          ]
    expect(
      risp([walk, { ...walk, moves: forced(1) }, { ...walk, moves: forced(2) }])
    ).equals(1)
  })

  it('is one whose runner stole second during it, with the pitches thrown since', function () {
    // He steals second after pitch `after` of five.
    const stolen = (after: number): GumboPlay[] =>
      game([
        [
          single,
          { ...strikeout, pitches: 'BCBCS', moves: [[1, '1B', '2B', after]] }
        ]
      ])
    for (const [after, pitches, strikes] of [
      [0, 4, 3],
      [1, 3, 2],
      [3, 1, 1]
    ]) {
      const plays = stolen(after)
      expect(batting(plays, 2).risp, `${after}`).deep.include({ pa: 1, k: 1 })
      expect(pitching(plays).risp, `${after}`).deep.include({
        bf: 1,
        k: 1,
        pitchedBf: 1,
        bfPitches: pitches,
        pitches,
        strikes,
        swings: 1,
        swingMisses: 1
      })
    }
    // On the last pitch: nobody was there as it was thrown.
    expect(batting(stolen(4), 2).risp.pa).equals(0)
    expect(pitching(stolen(4)).risp).deep.equals(
      emptyAdvancedStats().pitching.risp
    )
  })

  it('is not one whose runner left during it, but for the pitches before he did', function () {
    for (const to of ['out', 'score'] as const) {
      const plays = game([
        [double, { ...strikeout, pitches: 'BCCS', moves: [[1, '2B', to, 1]] }]
      ])
      expect(batting(plays, 2).risp.pa, to).equals(0)
      expect(pitching(plays).risp, to).deep.equals(thrownThere(2, 1, 2, 0, 0))
    }
  })

  it('follows a runner placed on second, who starts nowhere', function () {
    const placed: Move = [9, null, '2B', 0]
    const there = (...moves: Move[]): Array<number | null> => {
      const { risp } = pitching(
        game([[{ ...strikeout, pitches: 'BCCS', moves: [placed, ...moves] }]])
      )
      return [risp.bf, risp.pitches]
    }
    expect(there()).deep.equals([1, 4])
    expect(there([9, '2B', '3B', 1])).deep.equals([1, 4])
    expect(there([9, '2B', 'out', 1])).deep.equals([0, 2])
  })

  it('takes a move of no known event as the result’s', function () {
    const plays = game([
      [single, { ...strikeout, moves: [[1, '1B', '2B', 1]] }]
    ])
    const { details } = plays[1].runners![1] as { details: object }
    Object.assign(details, { playIndex: undefined })
    expect(batting(plays, 2).risp.pa).equals(0)
    expect(pitching(plays).risp.pitches).equals(0)
  })

  it('does not know the pitches of one a runner stole second during, without them', function () {
    const pa: Pa = { type: 'strikeout', pitches: null }
    const moves: Move[] = [[1, '1B', '2B', 0]]
    const plays = game([[single, { ...pa, moves }]])
    const { details } = plays[1].runners![0] as { details: object }
    Object.assign(details, { playIndex: 3 })
    expect(pitching(plays).risp).deep.include({
      bf: 1,
      pitchedBf: 0,
      pitches: null,
      strikes: null
    })
  })

  it('agrees with MLB’s own box score, two-out RBI too', function () {
    const { liveData } = JSON.parse(
      readFileSync(
        join(
          __dirname,
          '../../..',
          'src/common/gumbo/reference/feed776258.json'
        ),
        'utf8'
      )
    ) as {
      liveData: {
        plays: { allPlays: GumboPlay[] }
        boxscore: {
          teams: Record<
            'away' | 'home',
            {
              players: Record<string, { person: { id: number } }>
              info: Array<{
                fieldList: Array<{ label: string; value: string }>
              }>
            }
          >
        }
      }
    }
    const plays = liveData.plays.allPlays
    const result = expandedGameStatLines(
      plays,
      teams,
      playersOf(plays),
      undefined,
      HARD
    )
    if (result.kind !== 'lines') throw new Error(result.detail)
    for (const side of ['away', 'home'] as const) {
      const { players, info } = liveData.boxscore.teams[side]
      const official = new Map(
        info
          .flatMap(({ fieldList }) => fieldList)
          .map(({ label, value }) => [label, value.replace(/\.$/, '')])
      )
      const ids = new Set(Object.values(players).map(({ person }) => person.id))
      const his = result.lines
        .filter(({ gumboId }) => ids.has(gumboId))
        .map(({ advanced }) => advanced!.batting)
      const sum = (of: (line: AdvancedBatting) => number): number =>
        his.reduce((total, line) => total + of(line), 0)
      // In each half of this game a runner reached second in the middle of an
      // at-bat, which counting by its start would leave out.
      expect(
        `${sum(line => line.risp.h)}-for-${sum(line => line.risp.ab)}`,
        side
      ).equals(official.get('Team RISP'))
      // "Name; Name 2": a run each, or the number after the name.
      expect(
        sum(line => line.twoOutRbi),
        side
      ).equals(
        official
          .get('2-out RBI')!
          .split(';')
          .reduce(
            (total, each) => total + Number(/ (\d+)$/.exec(each)?.[1] ?? 1),
            0
          )
      )
    }
  })

  it('leaves out a half whose runners are not known', function () {
    const plays = game([[double, strikeout], [strikeout]], 4)
    expect(batting(plays, 2).risp.pa).equals(0)
    expect(batting(plays, 2)).deep.include({ lob: 0, pitchedPa: 1 })
    expect(pitching(plays)).deep.include({ leadoffOut: 0 })
    // The next half begins from its first batter.
    expect(pitching(plays, 1).leadoffOut).equals(1)
  })

  it('leaves out the half a game was reopened in, unless nothing had been scored', function () {
    const inning = [strikeout, strikeout, strikeout]
    const after = (
      score: Parameters<typeof carriedScore>[0],
      halves: Pa[][]
    ): AdvancedPitching => {
      const carried = carriedScore(score)
      const { inning: opened } = carried[carried.length - 1].about
      const { awayScore, homeScore } = carried[carried.length - 1].result
      const plays = game(halves, carried.length).map(play => ({
        ...play,
        about: {
          ...play.about,
          inning: (play.about.inning ?? 1) + (opened ?? 1) - 1
        },
        result: { ...play.result, awayScore, homeScore }
      }))
      return pitching([...carried, ...plays])
    }
    const whole = {
      leadoffOut: 1,
      firstTwoOut: 1,
      cleanInnings: 1,
      shortInnings: 1,
      noWalkInnings: 1
    }
    const none = Object.fromEntries(Object.keys(whole).map(key => [key, 0]))
    const inThird = {
      linescore: {
        innings: [
          { num: 1, away: { runs: 0 }, home: { runs: 0 } },
          { num: 2, away: { runs: 0 }, home: { runs: 0 } },
          { num: 3, away: { runs: 1 }, home: {} }
        ]
      },
      awayScore: 1,
      homeScore: 0
    }
    expect(after(inThird, [inning])).deep.include(none)
    // The next time he pitches, the half is known from its first batter.
    expect(after(inThird, [inning, inning, inning])).deep.include(whole)
    // Two totals tell of innings that nobody saw; no runs tell of none.
    const totals = { linescore: null, awayScore: 0, homeScore: 3 }
    expect(after(totals, [inning])).deep.include(none)
    expect(after({ ...totals, homeScore: 0 }, [inning])).deep.include(whole)
  })

  it('does not know the pitches of a half whose runners it does not, nor a strikeout looking there', function () {
    const kOf = (pitches: string): Pa => ({ type: 'strikeout', pitches })
    const ofHalf = (...half: Pa[]): AdvancedPitching['risp'] =>
      pitching(game([half, [strikeout]], 4)).risp
    const unknown = { bf: 0, pitches: null, strikes: null }
    expect(ofHalf(kOf('CSC'))).deep.include({ ...unknown, kl: null })
    expect(ofHalf(kOf('CCS'))).deep.include({ ...unknown, kl: 0 })
    // An at-bat that never finished there, with its pitches or without.
    for (const pitches of ['BC', null])
      expect(ofHalf(double, { ...caught, pitches })).deep.include(unknown)
    // The next half's are known, and none were with a runner there.
    expect(pitching(game([[double], [strikeout]], 4), 1).risp).deep.include({
      bf: 0,
      pitches: 0,
      strikes: 0,
      kl: 0
    })
  })

  /** Batter 1, on second, thrown out stealing third with the next man up. */
  const caught: Pa = {
    type: 'caught_stealing_3b',
    pitches: 'BCS',
    to: null,
    moves: [[1, '2B', 'out']]
  }
  /** What the pitches alone come to, with no plate appearance to count. */
  const thrownThere = (
    pitches: number,
    strikes: number,
    swingKnown: number,
    swings: number,
    swingMisses: number
  ): AdvancedPitching['risp'] => ({
    ...emptyAdvancedStats().pitching.risp,
    pitches,
    strikes,
    swingKnown,
    swings,
    swingMisses
  })

  it('counts the pitches of an at-bat there that never finished, and nothing else of it', function () {
    const outs = [flyOut, flyOut]
    const third: Pa = {
      ...caught,
      batter: 4,
      moves: [[3, '2B', 'out']]
    }
    for (const type of [
      'caught_stealing_3b',
      'pickoff_2b',
      'ts_at_bat_ended'
    ] as const) {
      const lines = linesOf(game([[...outs, double, { ...third, type }]]))
      const { extra, advanced } = lines.get(11)!
      expect(advanced!.pitching.risp, type).deep.equals(
        thrownThere(3, 2, 3, 1, 1)
      )
      // The simple line's other three were to batters with nobody there.
      expect([extra.pitches, extra.strikes]).deep.equals([6, 5])
      // The batter has no line for it, and so none there.
      expect(lines.has(4)).equals(false)
    }
    // With nobody on second or third, they are none of its pitches.
    expect(
      pitching(game([[single, { ...caught, moves: [[1, '1B', 'out']] }]])).risp
    ).deep.equals(emptyAdvancedStats().pitching.risp)
  })

  it('counts an at-bat a later play took up again by the runners each part had, and matches no other to its row', function () {
    // Picked off second with batter 2 up, who then strikes out with nobody
    // there; batter 4 has a man on second again.
    const plays = game([
      [
        double,
        { ...caught, type: 'pickoff_2b', batter: 2, pitches: 'BC' },
        { ...strikeout, batter: 2, pitches: 'CS' },
        { ...double, batter: 3 },
        { ...strikeout, batter: 4, pitches: 'BCCS' }
      ]
    ])
    expect(pitching(plays).risp).deep.include({
      bf: 1,
      pitchedBf: 1,
      bfPitches: 4,
      k: 1,
      firstPitchKnown: 1,
      fps: 0,
      pitches: 6,
      strikes: 4,
      swings: 1
    })
    expect(batting(plays, 2).risp.pa).equals(0)
    expect(batting(plays, 4).risp.pa).equals(1)
    // Batter 1 is still on second as batter 3 is taken up again.
    expect(
      pitching(
        game([
          [
            double,
            walk,
            {
              type: 'pickoff_1b',
              batter: 3,
              pitches: 'BC',
              to: null,
              moves: [[2, '1B', 'out']]
            },
            { ...strikeout, batter: 3, pitches: 'CS' }
          ]
        ])
      ).risp
    ).deep.include({ bf: 2, bfPitches: 6, pitches: 8, strikes: 3 })
  })

  it('gives each pitcher his own pitches of one, a man with no batter faced there among them', function () {
    const plays = game([[double, { ...caught, pitcher: 12, pitches: 'BC|SB' }]])
    expect(pitching(plays, 11).risp).deep.equals(thrownThere(2, 1, 2, 0, 0))
    expect(pitching(plays, 12).risp).deep.equals(thrownThere(2, 1, 2, 1, 1))
  })

  it('adds up to every pitch thrown once a runner is there', function () {
    // The leadoff triple's man never leaves third.
    const lines = linesOf(
      game([
        [
          triple,
          strikeout,
          walk,
          {
            type: 'caught_stealing_2b',
            batter: 4,
            pitcher: 12,
            pitches: 'BC|S',
            to: null,
            moves: [[3, '1B', 'out']]
          },
          { ...strikeout, batter: 4, pitcher: 12 }
        ]
      ])
    )
    for (const [id, before] of [
      [11, 1],
      [12, 0]
    ]) {
      const { extra, advanced } = lines.get(id)!
      const { risp, swingKnown, swingMisses } = advanced!.pitching
      expect([
        risp.pitches! + before,
        risp.strikes! + before,
        risp.swingKnown + before,
        risp.swingMisses
      ]).deep.equals([extra.pitches, extra.strikes, swingKnown, swingMisses])
    }
  })

  it('does not know the pitches of one that has no list of them, as the simple line does not', function () {
    for (const [pitches, count] of [
      [null, null],
      ['', 0]
    ] as const) {
      const { extra, advanced } = linesOf(
        game([
          [
            { ...double, pitches: '' },
            { ...caught, pitches }
          ]
        ])
      ).get(11)!
      expect([extra.pitches, extra.strikes]).deep.equals([count, count])
      const { risp } = advanced!.pitching
      expect([risp.bf, risp.pitches, risp.strikes]).deep.equals([
        0,
        count,
        count
      ])
    }
  })

  it('counts the batter’s whole line there', function () {
    // Batter 9 comes up each time with a new man on third.
    const with3rd = (pa: Pa): Pa[] => [
      { ...triple, batter: 1 },
      { ...pa, batter: 9 }
    ]
    const home: Move[] = [[1, '3B', 'score']]
    const halves = [
      { ...single, moves: home },
      { ...double, moves: home },
      { ...triple, moves: home },
      { type: 'home_run', pitches: 'E', hit: FLY, moves: home } satisfies Pa,
      strikeout,
      walk,
      { type: 'hit_by_pitch', pitches: 'H' } satisfies Pa,
      { type: 'sac_bunt', pitches: 'X', moves: home } satisfies Pa,
      { type: 'sac_fly', pitches: 'X', hit: FLY, moves: home } satisfies Pa,
      { type: 'field_error', pitches: 'D', hit: GROUND } satisfies Pa
    ].flatMap(pa => [with3rd(pa), []])
    expect(batting(game(halves), 9).risp).deep.equals({
      pa: 10,
      ab: 6,
      h: 4,
      singles: 1,
      doubles: 1,
      triples: 1,
      hr: 1,
      // The home run's own man too.
      rbi: 7,
      k: 1,
      bb: 1,
      hbp: 1,
      sh: 1,
      sf: 1,
      roe: 1
    })
    expect(pitching(game(halves)).risp).deep.equals({
      bf: 10,
      pitchedBf: 10,
      bfPitches: 15,
      ab: 6,
      h: 4,
      hr: 1,
      bb: 1,
      k: 1,
      hbp: 1,
      swingKnown: 15,
      swings: 8,
      swingMisses: 1,
      firstPitchKnown: 10,
      fps: 8,
      pitches: 15,
      strikes: 10,
      kl: 0
    })
  })

  it('does not know the pitches there once one plate appearance lacks them', function () {
    const plays = game([[double, strikeout, { ...strikeout, pitches: null }]])
    expect(pitching(plays).risp).deep.include({
      bf: 2,
      pitchedBf: 1,
      bfPitches: 3,
      pitches: null,
      strikes: null,
      kl: null
    })
    // A declared walk throws none, and leaves them known, unless its events
    // are missing: then `#P` is not known either.
    for (const [pitches, known] of [
      ['', 0],
      [null, null]
    ] as const) {
      const { extra, advanced } = linesOf(
        game([
          [
            { ...double, pitches: '' },
            { type: 'intent_walk', pitches }
          ]
        ])
      ).get(11)!
      expect(extra.pitches).equals(known)
      expect(advanced!.pitching.risp).deep.include({
        bf: 1,
        pitchedBf: 0,
        pitches: known,
        strikes: known
      })
    }
  })

  it('counts the pitches of a play there whose result is not charged, as the simple line does', function () {
    // The game stopped in the middle of the at-bat.
    const lines = linesOf(
      game([[double, { type: 'game_advisory', pitches: 'BCSF', to: null }]])
    )
    const { extra, advanced } = lines.get(11)!
    expect([extra.pitches, extra.strikes]).deep.equals([5, 4])
    expect(advanced!.pitching.risp).deep.equals(thrownThere(4, 3, 4, 2, 1))
    expect(advanced!.pitching).deep.include({ swingKnown: 5, swingMisses: 1 })
  })

  it('does not know the pitches there of either man of a walk one began and the other finished, without them', function () {
    const plays = game([
      [double, { ...walk, pitcher: 12, pitches: null }, strikeout]
    ])
    // The walk is the first man's.
    const { details } = plays[1].runners![0] as { details: object }
    Object.assign(details, { responsiblePitcher: { id: 11 } })
    for (const [id, bf] of [
      [11, 2],
      [12, 0]
    ])
      expect(pitching(plays, id).risp, `${id}`).deep.include({
        bf,
        pitches: null,
        strikes: null
      })
  })

  it('counts a strikeout an automatic strike ended there as the simple line does, not looking', function () {
    const { extra, advanced } = linesOf(
      game([[double, { type: 'strikeout', pitches: ['S', 'C', 'AC'] }]])
    ).get(11)!
    expect(extra.kl).equals(0)
    expect(advanced!.pitching.risp).deep.include({ k: 1, kl: 0, pitches: 2 })
  })

  it('gives a new pitcher’s pitches to him where no event says he came in', function () {
    // Each half’s first man, by its plays alone.
    const plays = game([
      [flyOut, flyOut, flyOut],
      [],
      [{ ...double, pitcher: 12 }, { ...strikeout, pitcher: 12 }, flyOut]
    ])
    expect(linesOf(plays).get(12)!.extra.pitches).equals(4)
    expect(pitching(plays, 12)).deep.include({ bfPitches: 4, swingKnown: 4 })
    expect(pitching(plays, 12).risp).deep.include({ pitches: 3, swings: 1 })
    expect(pitching(plays, 11).risp.pitches).equals(1)
  })
})

describe('advanced counts of a softball game', function () {
  it('starts each count at the strikes the rules give, where the record left none', function () {
    const plays = game([[{ ...flyOut, pitches: 'CFBX' }]])
    const after = (startStrikes: number): number =>
      linesOf(plays, { ...HARD, startStrikes }).get(1)!.advanced!.batting
        .twoStrikeThree
    expect(after(1)).equals(1)
    expect(after(0)).equals(0)
  })

  /** The same plays, the first `count` of them pitched by the team to itself. */
  const selfPitched = (plays: GumboPlay[], count: number): GumboPlay[] =>
    plays.map((play, at) =>
      at < count
        ? {
            ...play,
            matchup: { ...play.matchup, pitcher: { fullName: 'Team' } }
          }
        : play
    )

  it('counts the batters of a team that pitches to itself, and no pitcher', function () {
    const lines = linesOf(
      selfPitched(
        game([[{ ...flyOut, pitches: 'BBCFFX' }, walk, flyOut, flyOut]]),
        4
      )
    )
    expect([...lines.keys()]).deep.equals([1, 2, 3, 4])
    for (const { extra, advanced } of lines.values()) {
      expect(extra.lbfp).equals(null)
      expect(advanced!.pitching).deep.equals(emptyAdvancedStats().pitching)
    }
    expect(lines.get(1)!.advanced!.batting).deep.include({
      ps: 6,
      sixPitch: 1,
      qab: 1
    })
  })

  it('gives a pitcher who takes over from the team only his own pitches and innings', function () {
    const plays = selfPitched(
      game([
        [flyOut, strikeout, strikeout],
        [],
        [flyOut, flyOut, { ...flyOut, pitches: 'BX' }]
      ]),
      1
    )
    const { extra, advanced, pitch_outs: outs } = linesOf(plays).get(11)!
    expect([extra.pitches, extra.lbfp, outs]).deep.equals([10, 9, 5])
    // The first half was not his alone; the second was.
    expect(advanced!.pitching).deep.include({
      pitchedBf: 5,
      ipPitches: 10,
      ipOuts: 5,
      leadoffOut: 1,
      firstTwoOut: 1,
      cleanInnings: 1,
      shortInnings: 1,
      noWalkInnings: 1
    })
  })

  it('counts an automatic out as an out of the half, and as nobody’s batter, pitch or out', function () {
    const plays = game([
      [flyOut, flyOut, { type: 'home_run', pitches: 'CX', hit: FLY }, flyOut]
    ])
    plays[1] = {
      ...plays[1],
      result: { eventType: 'ts_automatic_out' },
      matchup: { batter: { fullName: '' }, pitcher: { id: 11 } },
      playEvents: [],
      runners: []
    }
    const lines = linesOf(plays)
    expect(lines.has(2)).equals(false)
    // Two were out as the home run came, one of them the empty spot's.
    expect(lines.get(3)!.advanced!.batting.twoOutRbi).equals(1)
    const { extra, advanced } = lines.get(11)!
    expect([extra.pitches, extra.lbfp]).deep.equals([4, 4])
    expect(advanced!.pitching).deep.include({
      pitchedBf: 3,
      ipPitches: 4,
      ipOuts: 2,
      cleanInnings: 0,
      shortInnings: 0,
      noWalkInnings: 0
    })
  })

  describe('scored to the end, seven innings', function () {
    const RULES = gameOf(usaSoftball())
    const pitch = (call: 'C' | 'F' | 'S' | 'U'): ScoringAction => ({
      type: 'pitch',
      call
    })
    /** Out on two strikes, since each count starts 1-1. */
    const out = [pitch('C'), pitch('C')]
    const illegal: ScoringAction = {
      type: 'batteryEvent',
      kind: 'illegal_pitch'
    }
    const homer: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing', trajectory: 'fly_ball' },
      { type: 'result', eventType: 'home_run' }
    ]
    /**
     * The home side's pitcher, 10, retires all 21 and leads off the bottom of
     * the first with the only run, so the seventh has no bottom.
     */
    const plateAppearances: ScoringAction[][] = [
      // Struck out on a foul, by his own batted ball, and swinging.
      [pitch('C'), pitch('F')],
      [pitch('C'), pitch('U')],
      [pitch('C'), pitch('S')],
      homer,
      out,
      out,
      out,
      // The top of the second, then a bottom opened by an illegal pitch.
      out,
      out,
      out,
      [illegal, ...out],
      ...Array.from({ length: 2 + 9 * 3 }, () => out)
    ]
    const scored = (): GumboPlay[] => {
      const start = freshGame(
        'g1',
        TEAMS,
        setupOf(rosteredGame()),
        undefined,
        RULES
      )
      const state = plateAppearances.reduce(
        (at, actions) => closed(played(at, ...actions)),
        start
      )
      return state.liveData.plays.allPlays.map(each =>
        foldPlay(state, each, { setupBefore: setupOf(state), actions: [] })
      )
    }
    const counted = (plays: GumboPlay[]): Map<number, ExpandedGameLine> =>
      linesOf(plays, {
        ...HARD,
        startStrikes: startCountOf(RULES.rules).strikes
      })

    it('counts seven innings for one pitcher and six for the other', function () {
      const plays = scored()
      expect(plays).to.have.length(40)
      expect(plays.at(-1)!.about).deep.include({ inning: 7, halfInning: 'top' })
      const lines = counted(plays)
      const winner = lines.get(10)!
      expect([winner.pitch_outs, winner.extra.pitches]).deep.equals([21, 42])
      expect(winner.extra.lbfp).equals(41)
      // Neither the foul nor his own ball is a strikeout looking.
      expect([winner.pitch_k, winner.extra.kl]).deep.equals([21, 18])
      expect(winner.advanced!.pitching).deep.include({
        ipPitches: 42,
        ipOuts: 21,
        pitchedBf: 21,
        threePitchBf: 21,
        leadoffOut: 7,
        firstTwoOut: 7,
        cleanInnings: 7,
        shortInnings: 7,
        noWalkInnings: 7,
        fps: 21,
        fpsOut: 21,
        swingMisses: 1
      })
      const loser = lines.get(1)!
      // The illegal pitch is a ball he threw.
      expect([loser.pitch_outs, loser.extra.pitches]).deep.equals([18, 38])
      expect(loser.advanced!.pitching).deep.include({
        ipOuts: 18,
        pitchedBf: 19,
        leadoffOut: 5,
        cleanInnings: 5,
        shortInnings: 6,
        noWalkInnings: 6,
        firstPitchKnown: 19,
        fps: 18
      })
      // Pitches an inning are over the innings pitched, seven and six.
      const perInning = [winner, loser].map(({ extra, advanced, ...line }) => {
        const simple = {
          pitches: extra.pitches,
          strikes: extra.strikes,
          outs: line.pitch_outs,
          bf: line.pitch_bf,
          bb: line.pitch_bb,
          k: line.pitch_k
        }
        return advancedPitchingRates(simple, advanced!.pitching).pPerIp
      })
      expect(perInning).deep.equals([6, 6.333])
      // One pitch a batter came after two strikes: no count began at 0-0.
      expect(lines.get(2)!.advanced!.batting).deep.include({
        pitchedPa: 3,
        ps: 6,
        twoStrikeThree: 0
      })
    })

    it('counts the same whatever type a pitch is given, or none', function () {
      const typed = (type: object | undefined): GumboPlay[] =>
        scored().map(each => {
          const { playEvents, ...rest } = each as GumboPlay & {
            playEvents: Array<{ isPitch?: boolean; details: object }>
          }
          return {
            ...rest,
            playEvents: playEvents.map(event =>
              event.isPitch === true
                ? { ...event, details: { ...event.details, type } }
                : event
            )
          }
        })
      const plain = [...counted(typed(undefined)).values()]
      for (const type of [
        { code: 'FF', description: 'Four-Seam Fastball' },
        { code: 'RB', description: 'Rise Ball' },
        {}
      ])
        expect([...counted(typed(type)).values()]).deep.equals(plain)
    })
  })

  it('changes nothing on the simple line', function () {
    const plays = game([
      [
        single,
        { ...walk, moves: [[1, '1B', '2B']] },
        strikeout,
        flyOut,
        flyOut
      ],
      [{ type: 'home_run', pitches: 'BE', hit: LINE }, strikeout]
    ])
    const simple = expandedGameStatLines(plays, teams, known)
    if (simple.kind !== 'lines') throw new Error(simple.detail)
    expect(
      [...linesOf(plays).values()].map(line => ({
        ...line,
        advanced: null
      }))
    ).deep.equals(simple.lines)
  })
})
