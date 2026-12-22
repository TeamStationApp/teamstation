import { expect } from 'chai'
import { describe, it } from 'mocha'

import { battedBallOf, exitVelocityOf, hasExitVelocity } from './battedBall'
import type { GumboPlay } from './gumboPlay'
import { DEFAULT_HARD_HIT_MPH } from './hardHit'

const RULE = { fenceDistanceFt: 300, hardHitMph: DEFAULT_HARD_HIT_MPH }

/** A play whose last pitch, after a ball, was put in play as `hitData` says. */
function inPlay(hitData?: Record<string, unknown>): GumboPlay {
  return {
    about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
    result: { eventType: 'field_out' },
    playEvents: [
      { index: 0, isPitch: true, details: { call: { code: 'B' } } },
      { index: 1, isPitch: true, details: { call: { code: 'X' } }, hitData }
    ]
  }
}
const hard = (hitData: Record<string, unknown>, rule = RULE): boolean | null =>
  battedBallOf(inPlay(hitData), rule)!.hard

describe('a batted ball', function () {
  it('is a ground ball, a line drive or a fly ball by its trajectory', function () {
    for (const [trajectory, kind] of [
      ['ground_ball', 'ground'],
      ['bunt_grounder', 'ground'],
      ['line_drive', 'line'],
      ['bunt_line_drive', 'line'],
      ['fly_ball', 'fly'],
      ['popup', 'fly'],
      ['bunt_popup', 'fly'],
      ['something_new', null]
    ])
      expect(battedBallOf(inPlay({ trajectory }), RULE)!.kind).equals(kind)
    expect(battedBallOf(inPlay(), RULE)).deep.equals({ kind: null, hard: null })
  })

  it('is none when the play put no ball in play', function () {
    const strikeout: GumboPlay = {
      ...inPlay(),
      playEvents: [
        { index: 0, isPitch: true, details: { call: { code: 'S' } } }
      ]
    }
    expect(battedBallOf(strikeout, RULE)).equals(null)
    expect(battedBallOf({ ...strikeout, playEvents: undefined }, RULE)).equals(
      null
    )
  })

  it('is hard hit as a line drive, and not as a bunted one or a fly ball', function () {
    expect(hard({ trajectory: 'line_drive' })).equals(true)
    for (const trajectory of [
      'bunt_line_drive',
      'bunt_grounder',
      'fly_ball',
      'popup'
    ])
      expect(hard({ trajectory }), trajectory).equals(false)
  })

  it('is hard hit as a ground ball an outfielder fielded, alone or with another', function () {
    const grounder = (location: string): boolean | null =>
      hard({ trajectory: 'ground_ball', location })
    for (const location of ['7', '8', '9', '78', '48', '89', '47', '69'])
      expect(grounder(location), location).equals(true)
    for (const location of ['1', '2', '3', '4', '5', '6', '34', '56'])
      expect(grounder(location), location).equals(false)
    // The fielder is believed before the distance.
    expect(
      hard({ trajectory: 'ground_ball', location: '6', totalDistance: 200 })
    ).equals(false)
  })

  it('is hard hit as a ground ball past the dirt of this fence, with no fielder', function () {
    // The dirt ends 47.5/118 of the way to the fence: 80.5 and 120.8 ft.
    for (const [fenceDistanceFt, edge] of [
      [200, 80.5],
      [300, 120.8]
    ]) {
      const rule = { ...RULE, fenceDistanceFt }
      const grounder = (totalDistance: number): boolean | null =>
        hard({ trajectory: 'ground_ball', totalDistance }, rule)
      expect(grounder(edge - 1)).equals(false)
      expect(grounder(edge + 1)).equals(true)
    }
    expect(hard({ trajectory: 'ground_ball' })).equals(null)
    expect(hard({ trajectory: 'ground_ball', location: '' })).equals(null)
  })

  it('is hard hit at the limit or faster, however it was hit', function () {
    const slow: Array<[Record<string, unknown>, boolean | null]> = [
      [{ trajectory: 'fly_ball' }, false],
      [{ trajectory: 'popup' }, false],
      [{ trajectory: 'bunt_grounder' }, false],
      [{ trajectory: 'ground_ball', location: '6' }, false],
      [{}, null],
      // Slow does not take a line drive's away.
      [{ trajectory: 'line_drive' }, true]
    ]
    for (const [hit, under] of slow) {
      const label = String(hit.trajectory)
      expect(hard({ ...hit, launchSpeed: 50 }), label).equals(true)
      expect(hard({ ...hit, launchSpeed: 49 }), label).equals(under)
      const rule = { ...RULE, hardHitMph: 75 }
      expect(hard({ ...hit, launchSpeed: 75 }, rule), label).equals(true)
      expect(hard({ ...hit, launchSpeed: 74 }, rule), label).equals(under)
    }
  })

  it('has an exit velocity only from a reading', function () {
    expect(exitVelocityOf(inPlay({ launchSpeed: 61.5 }))).equals(61.5)
    for (const launchSpeed of [undefined, null, 0, '61'])
      expect(exitVelocityOf(inPlay({ launchSpeed }))).equals(null)
    expect(hasExitVelocity([inPlay(), inPlay({ launchSpeed: 61.5 })])).equals(
      true
    )
    expect(hasExitVelocity([inPlay()])).equals(false)
    expect(hasExitVelocity([])).equals(false)
  })
})
