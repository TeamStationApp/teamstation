import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Box as SampledBox, MotionSamples } from '../../core/motion'
import {
  apartProblems,
  type Box,
  discOf,
  heroProblems,
  type HeroRow,
  KIND_REM,
  overName,
  pillOfLabel,
  PLACE_REM,
  rowProblems
} from './heroPillsLogic'

const box = (x: number, y: number, width: number, height: number): Box => ({
  x,
  y,
  width,
  height
})
/** Every box of a row, `times` as large, as an Android phone reads them. */
const scaled = (row: HeroRow, times: number): HeroRow =>
  JSON.parse(JSON.stringify(row), (_key, value: unknown) =>
    typeof value === 'number' ? value * times : value
  ) as HeroRow

const PLACE = { words: '1st Place', box: box(200, 20, 80, 24) }
const KIND = { words: 'Team', box: box(288, 20, 40, 20) }
/** The disc is 336 to 368 across, 8 after the kind pill. */
const TARGET = box(320, 20, 48, 48)
const managed: HeroRow = {
  row: [PLACE, KIND],
  target: TARGET,
  inner: { top: 20, right: 368 }
}
const LONE = { words: 'Team', box: box(328, 20, 40, 20) }
const visitor: HeroRow = {
  row: [LONE],
  under: [
    { words: '1st Place', box: box(288, 44, 80, 24) },
    { words: 'Following', box: box(278, 72, 90, 28) }
  ],
  inner: { top: 20, right: 368 }
}

describe('a hero card’s top row', function () {
  it('reads the disc from the gear’s target', function () {
    expect(discOf(TARGET)).deep.equals(box(336, 20, 32, 32))
  })

  it('reads a pill’s box from its label’s', function () {
    // A 16-point line in a pill of 20, and of 24.
    expect(pillOfLabel(box(299, 22, 18, 16), KIND_REM)).deep.equals(
      box(288, 20, 40, 20)
    )
    expect(pillOfLabel(box(213, 24, 54, 16), PLACE_REM)).deep.equals(
      box(200, 20, 80, 24)
    )
    expect(pillOfLabel(box(598, 44, 36, 32), KIND_REM, 2)).deep.equals(
      box(576, 40, 80, 40)
    )
  })

  it('passes a level, even row, with and without a gear', function () {
    expect(rowProblems(managed)).deep.equals([])
    expect(rowProblems(visitor)).deep.equals([])
    expect(rowProblems({ row: [LONE], inner: { right: 368 } })).deep.equals([])
    expect(rowProblems(scaled(managed, 2.625), { scale: 2.625 })).deep.equals(
      []
    )
  })

  it('names a pill off the disc’s top, or off the card’s with no gear', function () {
    const low = { words: 'Team', box: box(288, 26, 40, 20) }
    expect(rowProblems({ ...managed, row: [PLACE, low] })).deep.equals([
      "Team's top below the disc's is 6, not 0"
    ])
    expect(
      rowProblems({
        ...visitor,
        under: [],
        row: [{ words: 'Team', box: box(328, 38, 40, 20) }]
      })
    ).deep.equals(["Team's top below the row's is 18, not 0"])
  })

  it('names an uneven gap between the pills, and to the disc', function () {
    const wide = { words: '1st Place', box: box(194, 20, 80, 24) }
    expect(rowProblems({ ...managed, row: [wide, KIND] })).deep.equals([
      'the gap from 1st Place to Team is 14, not 8'
    ])
    const far = { words: 'Team', box: box(272, 20, 40, 20) }
    expect(rowProblems({ ...managed, row: [far] })).deep.equals([
      'the gap from Team to the disc is 24, not 8'
    ])
  })

  it('names a target too small to press, and a gear or a pill off the padding', function () {
    expect(
      rowProblems({
        row: [KIND],
        target: box(326, 20, 30, 30),
        inner: { right: 356 }
      })
    ).deep.equals(["the gear's target is 30 by 30, under 48"])
    expect(
      rowProblems({ ...managed, inner: { top: 20, right: 364 } })
    ).deep.equals(['the disc past the padding is 4, not 0'])
    expect(rowProblems({ row: [LONE], inner: { right: 360 } })).deep.equals([
      'Team past the padding is 8, not 0'
    ])
  })

  it('names pills over one another that do not end together, or are not in order', function () {
    expect(
      rowProblems({
        ...visitor,
        under: [
          { words: '1st Place', box: box(278, 44, 80, 24) },
          { words: 'Following', box: box(278, 60, 90, 28) }
        ]
      })
    ).deep.equals([
      "1st Place's right edge past Team's is -10, not 0",
      'Following is not under 1st Place'
    ])
  })

  it('has nothing to judge without a kind pill', function () {
    expect(rowProblems({ row: [], inner: { right: 368 } })).deep.equals([
      'no pill'
    ])
  })

  it('names what lies over a line of the name', function () {
    const lines = [box(80, 20, 100, 28), box(80, 48, 140, 28)]
    expect(overName(lines, [PLACE, KIND])).deep.equals([])
    expect(
      overName(lines, [{ words: 'Following', box: box(200, 60, 90, 28) }])
    ).deep.equals(['Following is over the name'])
    // Edges that touch are not one over the other.
    expect(
      overName(lines, [{ words: 'Team', box: box(179.5, 20, 40, 20) }])
    ).deep.equals([])
  })
})

describe('heroProblems', () => {
  type Frames = Array<SampledBox | undefined>
  /** Samples in the checker's form: each track by its label, a box a frame. */
  const samples = (
    tracks: Array<[label: string, frames: Frames]>
  ): MotionSamples => ({
    viewport: { width: 390, height: 844 },
    tracks: Object.fromEntries(
      tracks.map(([label], id) => [String(id), { label, text: false }])
    ),
    frames: tracks[0][1].map((_, at) => ({
      t: at * 16,
      boxes: Object.fromEntries(
        tracks.flatMap(([, frames], id) => {
          const drawn = frames[at]
          return drawn == null ? [] : [[String(id), drawn]]
        })
      )
    }))
  })
  /** How far along an eased change is, on each of its frames. */
  const EASED = [0, 0.1, 0.4, 0.7, 0.9, 1, 1]
  const SNAP = [0, 0, 0, 1, 1, 1, 1]
  const still = (box: SampledBox): Frames => EASED.map(() => box)
  const at = ([x, y, width, height]: number[], opacity = 1): SampledBox => [
    x,
    y,
    width,
    height,
    opacity,
    1
  ]
  const PILL = [200, 100, 60, 20]
  /** `box` moved `by` as far as each of `along`, at `opacities`. */
  const moving = (
    [x, ...rest]: number[],
    by: number,
    along = EASED,
    opacities = along.map(() => 1)
  ): Frames => along.map((far, i) => at([x + by * far, ...rest], opacities[i]))
  const fading = (box: number[], along = EASED): Frames =>
    along.map(opacity => (opacity === 0 ? undefined : at(box, opacity)))
  const out = (frames: Frames): Frames => [...frames].reverse()
  const kind = { what: 'the pill', label: 'hero-kind-pill' } as const

  it('passes a pill that slides as the gear fades in beside it', () => {
    const drawn = samples([
      ['hero-kind-pill', moving(PILL, -40)],
      ['Manage', fading([260, 100, 48, 48])],
      // The views around them take their settled size at once.
      ['hero-stack', SNAP.map(far => at([200 - 40 * far, 100, 60, 20]))],
      ['team-card-end', SNAP.map(far => at([200, 100, 60 + 40 * far, 48]))]
    ])
    expect(
      heroProblems(drawn, [
        { ...kind, does: 'stays', slides: true },
        { what: 'the gear', label: 'Manage', disc: true, does: 'comes' }
      ])
    ).deep.equals([])
  })

  it('passes a cross-fade in place, and one thing replaced by another', () => {
    const drawn = samples([
      ['Follow Demo Hawks', out(fading(PILL))],
      ['Follow Demo Hawks', fading(PILL)],
      ['hero-kind-pill', still(at([200, 70, 60, 20]))]
    ])
    expect(
      heroProblems(drawn, [
        { what: 'Follow', label: 'Follow Demo Hawks', does: 'replaced' },
        { ...kind, does: 'stays' }
      ])
    ).deep.equals([])
  })

  it('passes a pill that waits at half strength, before and after', () => {
    const half = EASED.map(far => far / 2)
    const drawn = samples([
      ['Follow Demo Hawks', out(fading(PILL))],
      ['Follow Demo Hawks', fading(PILL, half)]
    ])
    const follow = { what: 'Follow', label: 'Follow Demo Hawks' }
    expect(
      heroProblems(drawn, [{ ...follow, does: 'replaced', waits: 'after' }])
    ).deep.equals([])
    expect(heroProblems(drawn, [{ ...follow, does: 'replaced' }])).deep.equals([
      'Follow is not whole after'
    ])
    const answered = samples([
      ['Follow Demo Hawks', out(fading(PILL, half))],
      ['Unfollow Demo Hawks', fading([170, 100, 90, 20])]
    ])
    expect(
      heroProblems(answered, [{ ...follow, does: 'goes', waits: 'before' }])
    ).deep.equals([])
    const both = ['Follow Demo Hawks', 'Unfollow Demo Hawks'].map(label => ({
      what: label,
      label
    }))
    expect(apartProblems(answered, both)).deep.equals([])
    const apart = samples([
      ['Follow Demo Hawks', out(fading(PILL, half))],
      ['Unfollow Demo Hawks', fading([180, 100, 90, 20])]
    ])
    expect(apartProblems(apart, both)).deep.equals([
      'Follow Demo Hawks, Unfollow Demo Hawks: their rights are 10 apart'
    ])
  })

  it('names a pill or the gear that makes its move in one frame', () => {
    expect(
      heroProblems(samples([['hero-kind-pill', moving(PILL, -40, SNAP)]]), [
        { ...kind, does: 'stays', slides: true }
      ])
    ).deep.equals([
      'the pill its left moves 40 with 0 frames between',
      'the pill its right moves 40 with 0 frames between'
    ])
    const most = [0, 0.1, 0.12, 0.14, 0.95, 1, 1]
    expect(
      heroProblems(
        samples([['Manage', moving([260, 100, 48, 48], -40, most)]]),
        [
          {
            what: 'the gear',
            label: 'Manage',
            disc: true,
            does: 'stays',
            slides: true
          }
        ]
      )[0]
    ).equals('the gear its left makes 32.4 of its 40 in one frame')
  })

  it('passes one that fades out early in its slide, and names its jump', () => {
    // Sampled from a browser: gone while the pill it rides with still slides.
    const faded = [1, 0.97, 0.71, 0.32, 0.18, 0.08, 0, 0]
    const going = (along: number[]): string[] =>
      heroProblems(
        samples([['hero-kind-pill', moving(PILL, -100, along, faded)]]),
        [{ ...kind, does: 'goes', slides: true }]
      )
    expect(going([0, 0, 0, 0.16, 0.23, 0.28, 0.35, 0.35])).deep.equals([])
    expect(going([0, 0, 0, 0, 0.14, 0.28, 0.35, 0.35])[0]).equals(
      'the pill its left moves 28 with 1 frames between'
    )
    expect(going([0, 0, 0, 0.28, 0.28, 0.28, 0.35, 0.35])[0]).equals(
      'the pill its left moves 28 with 0 frames between'
    )
    // One that comes is drawn to the end of its slide: no allowance.
    const coming = moving(PILL, -40, [0, 0, 0.3, 0.6, 1, 1, 1], EASED)
    expect(
      heroProblems(samples([['hero-kind-pill', coming]]), [
        { ...kind, does: 'comes', slides: true }
      ])[0]
    ).equals('the pill its left moves 40 with 2 frames between')
  })

  it('names one that goes back, and one that moves where it must rest', () => {
    const wander = [0, 0.4, 0.2, 0.6, 0.8, 1, 1]
    expect(
      heroProblems(samples([['hero-kind-pill', moving(PILL, 40, wander)]]), [
        { ...kind, does: 'stays', slides: true }
      ])
    ).include('the pill its left goes back')
    const there = [0, 0.4, 0.8, 0.4, 0.2, 0, 0]
    // Part of the way and home again, for one that is to move or to rest.
    const loop = samples([['hero-kind-pill', moving(PILL, 40, there)]])
    expect(heroProblems(loop, [{ ...kind, does: 'stays' }])[0]).equals(
      'the pill its left moves 32 where it must rest'
    )
    expect(
      heroProblems(loop, [{ ...kind, does: 'stays', slides: true }])
    ).deep.equals(['the pill is where it was'])
    // One that comes while it is moved there and back.
    const coming = samples([
      ['hero-kind-pill', moving(PILL, 40, [0, 0, 0.8, 0.4, 0.2, 0, 0], EASED)]
    ])
    expect(
      heroProblems(coming, [{ ...kind, does: 'comes', slides: true }])[0]
    ).equals('the pill its left goes 32 and back')
  })

  it('names a piece that comes or goes with no frame between, or not at all', () => {
    const popped = samples([['Manage', fading(PILL, SNAP)]])
    const gear = { what: 'the gear', label: 'Manage' }
    expect(heroProblems(popped, [{ ...gear, does: 'comes' }])).deep.equals([
      'the gear comes with 0 frames of its fade between'
    ])
    const left = samples([['Manage', out(fading(PILL, SNAP))]])
    expect(heroProblems(left, [{ ...gear, does: 'goes' }])).deep.equals([
      'the gear goes with 0 frames of its fade between'
    ])
    expect(heroProblems(left, [{ ...gear, does: 'comes' }])).deep.equals([
      'the gear is not there to have come',
      'the gear is there 0 times after'
    ])
    const half = samples([['Manage', EASED.map(far => at(PILL, far / 2))]])
    expect(heroProblems(half, [{ ...gear, does: 'comes' }])).deep.equals([
      'the gear is not whole after'
    ])
    expect(
      heroProblems(samples([['Manage', still(at(PILL, 0.5))]]), [
        { ...gear, does: 'stays' }
      ])
    ).deep.equals(['the gear is not whole throughout'])
    const twice = samples([
      ['Manage', still(at(PILL))],
      ['Manage', still(at(PILL))]
    ])
    expect(heroProblems(twice, [{ ...gear, does: 'stays' }])).deep.equals([
      'the gear is there 2 times after'
    ])
  })

  it('finds a place by its words among other badges', () => {
    const badge = (x: number): number[] => [x, 100, 80, 24]
    const words = (x: number): number[] => [x + 12, 104, 56, 16]
    const drawn = samples([
      ['settings-pill-badge', still(at(badge(280)))],
      ['Team', still(at(words(280)))],
      ['settings-pill-badge', fading(badge(190), SNAP)],
      ['1st Place', fading(words(190), SNAP)]
    ])
    const place = {
      what: 'the place',
      label: '1st Place',
      inside: 'badge' as const
    }
    expect(heroProblems(drawn, [{ ...place, does: 'comes' }])).deep.equals([
      'the place comes with 0 frames of its fade between'
    ])
    expect(
      heroProblems(drawn, [
        {
          what: 'the kind',
          label: 'Team',
          inside: 'badge' as const,
          does: 'stays'
        }
      ])
    ).deep.equals([])
  })

  it('takes no notice of a name in the header, or of where words are', () => {
    const drawn = samples([
      ['Demo Hawks', still(at([100, 10, 90, 20]))],
      ['Demo Hawks', fading([60, 120, 90, 20])],
      ['Demo Hawks', out(moving([60, 100, 90, 20], 30, EASED, EASED))],
      ['Demo Hawks', still(at([60, 500, 90, 20]))]
    ])
    expect(
      heroProblems(
        drawn,
        [
          {
            what: 'the name',
            label: 'Demo Hawks',
            words: true,
            does: 'replaced'
          }
        ],
        { top: 60, bottom: 400 }
      )
    ).deep.equals([])
  })

  it('with Reduce Motion, passes a jump and names a slide', () => {
    const piece = { ...kind, does: 'stays', slides: true } as const
    expect(
      heroProblems(
        samples([['hero-kind-pill', moving(PILL, -40, SNAP)]]),
        [piece],
        { reduced: true }
      )
    ).deep.equals([])
    expect(
      heroProblems(samples([['hero-kind-pill', moving(PILL, -40)]]), [piece], {
        reduced: true
      })[0]
    ).equals('the pill its left slides 40 with Reduce Motion on')
  })
})
