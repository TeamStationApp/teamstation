import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  analyzeMotion,
  type Box,
  type MotionFlag,
  type MotionSamples
} from '../../core/motion'
import {
  type Allowance,
  beforeItsEntrance,
  headerTitle,
  judged,
  labelFadesBack,
  pageCut,
  recycledRow,
  resultsSwap,
  rowsCloseUp,
  sampled,
  scaledAway,
  tickerRestarts,
  underPlayers
} from './playersMotion'

type Track = [label: string, boxes: Array<Box | null>]

/** A change whose frames hold `tracks`, `ms` apart, in a phone's window. */
function change(tracks: Track[], ms: number): MotionSamples {
  return {
    viewport: { width: 390, height: 844 },
    tracks: Object.fromEntries(
      tracks.map(([label], id) => [String(id), { label, text: false }])
    ),
    frames: tracks[0][1].map((_, i) => ({
      t: i * ms,
      boxes: Object.fromEntries(
        tracks.flatMap(([, boxes], id) => {
          const box = boxes[i]
          return box == null ? [] : [[String(id), box]]
        })
      )
    }))
  }
}

const flag = (
  kind: MotionFlag['kind'],
  element: string,
  frames: [number, number],
  more: Partial<MotionFlag> = {}
): MotionFlag => ({
  kind,
  elements: [element],
  frames,
  times: frames.map(i => i * 16),
  detail: element,
  ...more
})

/** Whether `allowance` takes the last of `flags`, the frames `ms` apart. */
function takesAt(
  ms: number,
  allowance: Allowance,
  tracks: Track[],
  ...flags: MotionFlag[]
): boolean {
  const { allowed } = judged(sampled(change(tracks, ms), flags), [allowance])
  return allowed.includes(flags[flags.length - 1])
}
const takes = (
  allowance: Allowance,
  tracks: Track[],
  ...flags: MotionFlag[]
): boolean => takesAt(16, allowance, tracks, ...flags)

const at = (x: number, y: number, opacity = 1, shown = 1): Box => [
  x,
  y,
  358,
  70,
  opacity,
  shown
]
const list = (x: number, opacity = 1): Box => [x, 178, 358, 566, opacity, 1]

describe('what a season’s Players accepts of the motion check', function () {
  it('takes the page put under Players only while Players rests over it', function () {
    const page: Track = [
      'Season',
      [
        at(16, 400, 0),
        at(-101, 400),
        at(-101, 400),
        at(-60, 400),
        at(-20, 400),
        at(16, 400)
      ]
    ]
    const leaves: Track = [
      'pool-search-list',
      [list(16), list(16), list(16), list(120), list(260), list(380)]
    ]
    const pop = flag('pop-in', 'Season', [0, 1])
    expect(takes(underPlayers, [page, leaves], pop)).equals(true)
    // Players already on its way, half clear, or never leaving: in sight.
    for (const boxes of [
      [list(16), list(60), list(120), list(200), list(300), list(380)],
      [list(16), list(16, 0.5), list(16, 0.5), list(120), list(260), list(380)],
      [list(16), list(16), list(16), list(16), list(16), list(16)]
    ])
      expect(
        takes(underPlayers, [page, ['pool-search-list', boxes]], pop)
      ).equals(false)
    // What comes where it stood, or was not there, as the header's title, is not the page.
    for (const before of [at(16, 12, 0), null]) {
      const still: Track = [
        'Season',
        [before, ...new Array(5).fill(at(16, 12))]
      ]
      expect(takes(underPlayers, [still, leaves], pop)).equals(false)
    }
    // Nor is a page seen whole that then jumps to its slide's start.
    const jumps: Track = [
      'Season',
      [
        at(16, 400, 0),
        at(16, 400),
        at(-101, 400),
        at(-60, 400),
        at(-20, 400),
        at(16, 400)
      ]
    ]
    expect(takes(underPlayers, [jumps, leaves], pop)).equals(false)
    expect(
      takes(
        underPlayers,
        [jumps, leaves],
        flag('snap', 'Season', [1, 2], { edge: 'left', px: 117 })
      )
    ).equals(false)
  })

  it('takes the header’s title in the frame the page changes, and in no other', function () {
    const title: Track = ['Spring 2027', [[64, 12, 262, 22, 1, 1], null, null]]
    const players: Track = ['Players', [null, at(406, 68, 1, 0), at(16, 68)]]
    const allowance = headerTitle('Spring 2027')
    const pop = flag('pop-out', 'Spring 2027', [0, 1])
    expect(takes(allowance, [title, players], pop)).equals(true)
    const late: Track = ['Players', [null, null, at(16, 68)]]
    expect(takes(allowance, [title, late], pop)).equals(false)
    const below: Track = ['Spring 2027', [at(64, 300), null, null]]
    expect(takes(allowance, [below, players], pop)).equals(false)
    // One in the header, and one on the page that went with it.
    expect(takes(allowance, [title, below, players], pop)).equals(false)
    const other: Track = ['Save', [[64, 12, 262, 22, 1, 1], null, null]]
    expect(
      takes(allowance, [other, players], flag('pop-out', 'Save', [0, 1]))
    ).equals(false)
  })

  it('takes a row gone with its list only when the list then fades in', function () {
    const pop = flag('pop-out', 'Lou', [0, 1])
    const row: Track = ['Lou', [at(16, 200), null, null, null, null, null]]
    const swap = (
      ms: number,
      opacities: number[],
      { reduced = false, gone = row } = {}
    ): boolean =>
      takesAt(
        ms,
        resultsSwap(reduced),
        [gone, ['pool-search-list', opacities.map(o => list(16, o))]],
        pop
      )
    expect(swap(40, [1, 0, 0.2, 0.5, 0.8, 1])).equals(true)
    // The frames a busy machine painted of it, with Reduce Motion: two.
    expect(swap(33, [1, 0, 0.27, 0.56, 0.96, 1], { reduced: true })).equals(
      true
    )
    for (const [ms, opacities] of [
      // Never gone, back at once, at once after a wait, or never back.
      [40, [1, 1, 1, 1, 1, 1]],
      [40, [1, 0, 1, 1, 1, 1]],
      [40, [1, 0, 0, 0, 0, 1]],
      [40, [1, 0, 0, 0, 0, 0]],
      // Sooner than the fade, and back part of the way.
      [16, [1, 0, 0.2, 0.5, 0.8, 1]],
      [40, [1, 0, 0.5, 0.2, 0.8, 1]]
    ] as Array<[number, number[]]>)
      expect(swap(ms, opacities), `${ms} ms: ${opacities.join()}`).equals(false)
    // As long as the shorter fade of Reduce Motion is too short without it.
    expect(swap(24, [1, 0, 0.4, 0.7, 0.9, 1], { reduced: true })).equals(true)
    expect(swap(24, [1, 0, 0.4, 0.7, 0.9, 1])).equals(false)
    const outside: Track = ['Lou', [at(16, 90), null, null, null, null, null]]
    expect(swap(40, [1, 0, 0.2, 0.5, 0.8, 1], { gone: outside })).equals(false)
  })

  it('takes a row put past the window once its fade’s time is up, and no row in sight', function () {
    const snap = flag('snap', 'search-result-row', [4, 5], {
      edge: 'top',
      px: 1660
    })
    /** A row fading by `opacities` at its place, then put at `to`. */
    const put = (ms: number, opacities: number[], to: Box): boolean =>
      takesAt(
        ms,
        recycledRow,
        [
          [
            'search-result-row',
            [...opacities.map(o => at(16, 178, o)), to] as Box[]
          ]
        ],
        { ...snap, px: to[1] - 178 }
      )
    const past = at(16, 1838, 1, 0)
    expect(put(40, [1, 0.7, 0.4, 0.2, 0.05], past)).equals(true)
    // The last frame painted can be from before the fade's end.
    expect(put(40, [1, 1, 0.7, 0.3, 0.12], past)).equals(true)
    for (const [ms, opacities] of [
      // Part way through the fade, at rest part way, whole, or coming back.
      [16, [1, 0.7, 0.5, 0.3, 0.12]],
      [40, [1, 0.5, 0.5, 0.5, 0.5]],
      [40, [1, 1, 1, 1, 1]],
      [40, [1, 0.3, 0.2, 0.1, 0.4]]
    ] as Array<[number, number[]]>)
      expect(put(ms, opacities, past), `${ms} ms: ${opacities.join()}`).equals(
        false
      )
    // Still in the window.
    expect(put(40, [1, 0.7, 0.4, 0.2, 0.05], at(16, 378))).equals(false)
    // The empty space under the list draws nothing at any opacity.
    expect(
      takes(
        recycledRow,
        [['list-gap', [at(16, 252), at(16, 1913, 1, 0)]]],
        flag('snap', 'list-gap', [0, 1], { edge: 'top', px: 1661 })
      )
    ).equals(true)
  })

  it('takes a long line back at its start only from its end, after its pause', function () {
    const LINE = 'search-result-associations'
    const line = (x: number, width = 241): Box => [x, 382, width, 18, 1, 0.95]
    const room: Box = [87, 382, 230, 18, 1, 1]
    /** The line at each of `xs`, 500 ms apart, the last a jump there. */
    const jumps = (
      xs: number[],
      { width = 241, label = LINE, edge = 'left' } = {}
    ): boolean => {
      const last = xs.length - 1
      return takesAt(
        500,
        tickerRestarts,
        [
          [label, xs.map(x => line(x, width))],
          [`${LINE}-viewport`, xs.map(() => room)]
        ],
        flag('snap', label, [last - 1, last], {
          edge,
          px: Math.abs(xs[last] - xs[last - 1])
        })
      )
    }
    expect(jumps([87, 80, 76, 76, 76, 76, 87])).equals(true)
    // At its end since before the check began.
    expect(jumps([76, 76, 87])).equals(true)
    // Before its pause is over, from part way, to part way, or past its end.
    expect(jumps([87, 80, 76, 76, 87])).equals(false)
    expect(jumps([80, 80, 80, 80, 80, 80, 87])).equals(false)
    expect(jumps([76, 76, 76, 76, 76, 76, 96])).equals(false)
    expect(jumps([70, 70, 70, 70, 70, 70, 87])).equals(false)
    // A line that fits its room never moves.
    expect(jumps([76, 76, 87], { width: 200 })).equals(false)
    expect(jumps([76, 76, 87], { label: 'search-result-name' })).equals(false)
    expect(jumps([76, 76, 87], { edge: 'top' })).equals(false)
  })

  it('takes a dialog clear at the end of its scale, and none that goes while large', function () {
    const wide = (width: number, opacity = 1): Box => [
      195 - width / 2,
      300,
      width,
      width / 4,
      opacity,
      1
    ]
    const leaves = (widths: number[], after: Array<Box | null>): boolean =>
      takes(
        scaledAway,
        [['Remove?', [...widths.map(w => wide(w)), ...after]]],
        flag('pop-out', 'Remove?', [widths.length - 1, widths.length])
      )
    expect(leaves([326, 224, 156, 88, 54], [wide(21, 0), null])).equals(true)
    expect(leaves([326, 326, 326, 326, 326], [wide(326, 0), null])).equals(
      false
    )
    // Barely begun, small in one step, or drawn again.
    expect(leaves([326, 316, 306, 296, 286], [wide(276, 0), null])).equals(
      false
    )
    expect(leaves([326, 326, 326, 326, 54], [wide(21, 0), null])).equals(false)
    expect(leaves([326, 224, 156, 88, 54], [wide(21, 0), wide(326)])).equals(
      false
    )
  })

  it('takes rows that close up by one place, and no further, down or aside', function () {
    const slides = (to: Box, px: number): boolean =>
      takes(
        rowsCloseUp,
        [
          ['pool-search-list', [list(16), list(16)]],
          ['search-result-row', [at(16, 200), at(16, 200)]],
          ['search-result-row', [at(16, 282), to]]
        ],
        flag('reduced-slide', 'search-result-row', [0, 1], { edge: 'top', px })
      )
    expect(slides(at(16, 200), 82)).equals(true)
    expect(slides(at(16, 118), 164)).equals(false)
    expect(slides(at(16, 364), 82)).equals(false)
  })

  it('takes a page cut only when every pop is in the frame Players goes', function () {
    const cut: Track[] = [
      ['pool-search-list', [list(16), null, null]],
      ['Season', [null, at(16, 300), at(16, 300)]],
      ['Late', [null, null, at(16, 500)]]
    ]
    const pop = flag('pop-in', 'Season', [0, 1])
    expect(takes(pageCut, cut, pop)).equals(true)
    expect(takes(pageCut, cut, flag('pop-in', 'Late', [1, 2]), pop)).equals(
      false
    )
    const stays: Track[] = [
      ['pool-search-list', [list(16), list(16), list(16)]],
      cut[1]
    ]
    expect(takes(pageCut, stays, pop)).equals(false)
  })

  it('takes a pressed label that fades back in its place, and not one gone', function () {
    const label = (opacities: number[]): Track[] => [
      ['Save', opacities.map(o => at(300, 83, o))]
    ]
    const pop = flag('pop-out', 'Save', [0, 1])
    const allowance = labelFadesBack('Save')
    const back = (opacities: number[]): boolean =>
      takesAt(40, allowance, label(opacities), pop)
    expect(back([1, 0, 0.2, 0.5, 0.8, 1])).equals(true)
    expect(back([1, 0, 0, 0, 0, 0])).equals(false)
    expect(back([1, 0, 1, 1, 1, 1])).equals(false)
  })

  it('takes a dialog sampled whole only when no frame painted it so', function () {
    const once: Track[] = [['Remove?', [null, at(32, 298), null]]]
    const pop = flag('pop-in', 'Remove?', [0, 1])
    const grows = beforeItsEntrance([
      [0, 1],
      [25, 1],
      [326, 1]
    ])
    expect(takes(grows, once, pop)).equals(true)
    // Painted whole first, then small; whole and unmoving; or never seen.
    for (const painted of [
      [
        [326, 1],
        [25, 1],
        [326, 1]
      ],
      [
        [326, 1],
        [326, 1]
      ],
      []
    ] as Array<Array<[number, number]>>)
      expect(takes(beforeItsEntrance(painted), once, pop)).equals(false)
    const stays: Track[] = [['Remove?', [null, at(32, 298), at(32, 298)]]]
    expect(takes(grows, stays, pop)).equals(false)
  })

  it('takes a dialog sampled whole and then growing from small, and no real jump of it', function () {
    const painted: Array<[number, number]> = [
      [0, 1],
      [25, 1],
      [326, 1]
    ]
    /** The title and a button, `scale` of their size about the same centre. */
    const scaled = (scales: Array<number | null>): Track[] =>
      [
        { label: 'Leave?', y: 313, h: 31 },
        { label: 'Keep editing', y: 482, h: 48 }
      ].map(({ label, y, h }) => [
        label,
        scales.map((k): Box | null =>
          k === null
            ? null
            : [195 - 163 * k, 422 + (y - 422) * k, 326 * k, h * k, 1, 1]
        )
      ])
    const grow = [0.075, 0.15, 0.23, 0.3, 0.38, 0.46, 0.54, 0.62, 0.7, 0.78]
    const end = [0.86, 0.94, 1, 1, 1, 1]
    const stands = (
      scales: Array<number | null>,
      seen: Array<[number, number]> = painted
    ): number => {
      const samples = change(scaled(scales), 16)
      const flags = analyzeMotion(samples)
      expect(flags, 'the check flags it').not.deep.equals([])
      return judged(sampled(samples, flags), [beforeItsEntrance(seen)]).stands
        .length
    }
    expect(stands([null, null, 1, ...grow, ...end])).equals(0)
    expect(stands([null, null, 1, null, ...grow, ...end])).equals(0)
    // Painted whole first: a flash that people see.
    expect(
      stands(
        [null, null, 1, ...grow, ...end],
        [
          [326, 1],
          [25, 1],
          [326, 1]
        ]
      )
    ).above(0)
    // Whole for two samples, a jump to whole, one after a stop, or no entrance.
    expect(stands([null, null, 1, 1, ...grow, ...end])).above(0)
    expect(stands([null, null, 1, 0.075, 1, 1, 1, 1])).above(0)
    const stops = [0.075, 0.15, 0.15, 0.15, 0.15, 0.15]
    expect(stands([null, null, 1, ...stops, 1, 1, 1, 1])).above(0)
    expect(stands([null, null, 1, 1, 1, 1, 1])).above(0)
  })
})
