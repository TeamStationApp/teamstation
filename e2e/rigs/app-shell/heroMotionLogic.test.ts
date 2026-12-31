import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  analyzeMotion,
  type Box,
  type MotionFlag,
  type MotionSamples
} from '../../core/motion'
import {
  drawnTooSlowly,
  faintPillSized,
  labelBlinked,
  nameFaults,
  namePanned,
  type NameSeen,
  pillPassed,
  tableLineLeft
} from './heroMotionLogic'

const whole = (top: number, opacity = 1): Box => [0, top, 100, 20, opacity, 1]

/** A page that draws `Score` as given at each time, and `Replay` from `come` on. */
function drawn(
  steps: Array<[number, Box | null]>,
  come: number
): MotionSamples {
  return {
    viewport: { width: 400, height: 800 },
    tracks: {
      a: { label: 'Score', text: true },
      b: { label: 'Replay', text: true }
    },
    frames: steps.map(([t, box], index) => ({
      t,
      boxes: {
        ...(box == null ? {} : { a: box }),
        ...(index >= come ? { b: whole(300, 0.5) } : {})
      }
    }))
  }
}
const flagsOf = (samples: MotionSamples): MotionFlag[] =>
  analyzeMotion(samples).filter(({ elements }) => elements.includes('Score'))
const excused = (samples: MotionSamples): boolean[] =>
  flagsOf(samples).map(flag => drawnTooSlowly(flag, samples))

describe('a flag raised by a machine too slow to draw the motion', function () {
  it('is a fade whose frames were held up after the change was drawn', function () {
    const samples = drawn(
      [
        [0, whole(100)],
        [200, whole(100)],
        [300, whole(100, 0)],
        [317, whole(100, 0)]
      ],
      1
    )
    expect(flagsOf(samples).map(({ kind }) => kind)).deep.equals(['pop-out'])
    expect(excused(samples)).deep.equals([true])
    // The shortest fade of all, gone in one dropped frame.
    const dropped = (ms: number): MotionSamples =>
      drawn(
        [
          [0, whole(100)],
          [16, whole(100)],
          [32, whole(100)],
          [32 + ms, whole(100, 0)],
          [48 + ms, whole(100, 0)]
        ],
        1
      )
    expect(excused(dropped(56))).deep.equals([true])
    expect(excused(dropped(33))).deep.equals([false])
  })

  it('is not one that goes in the frame that draws the change, however late, or between frames on time', function () {
    expect(
      excused(
        drawn(
          [
            [0, whole(100)],
            [200, whole(100, 0)],
            [217, whole(100, 0)]
          ],
          1
        )
      )
    ).deep.equals([false])
    expect(
      excused(
        drawn(
          [
            [0, whole(100)],
            [16, whole(100)],
            [32, whole(100)],
            [48, whole(100, 0)],
            [64, whole(100, 0)]
          ],
          1
        )
      )
    ).deep.equals([false])
  })

  it('is a fade seen midway as a frame was dropped or the change came late, not one seen only gone', function () {
    // Cut off by its box, what fades is out of sight before it has faded.
    const cut = (opacity: number): Box => [0, 100, 100, 20, opacity, 0]
    const fade = (midway: number, ms: number, change = 16): MotionSamples =>
      drawn(
        [
          [0, whole(100)],
          [change, whole(100)],
          [change + 16, whole(100)],
          [change + 16 + ms, cut(midway)],
          [change + 48 + ms, cut(0)]
        ],
        1
      )
    for (const samples of [
      fade(0.2, 25),
      fade(0.2, 16),
      fade(0, 25),
      fade(0.2, 16, 100),
      fade(0, 16, 100)
    ])
      expect(flagsOf(samples).length).greaterThan(0)
    expect(excused(fade(0.2, 25)).every(Boolean)).equals(true)
    expect(excused(fade(0.2, 16)).some(Boolean)).equals(false)
    expect(excused(fade(0, 25)).some(Boolean)).equals(false)
    expect(excused(fade(0.2, 16, 100)).every(Boolean)).equals(true)
    expect(excused(fade(0, 16, 100)).some(Boolean)).equals(false)
  })

  it('is a fade two late frames missed between them, not one the change was drawn in', function () {
    const late = (ms: number, come = 1): MotionSamples =>
      drawn(
        [
          [0, whole(100)],
          [16, whole(100)],
          [16 + ms, whole(100)],
          [16 + 2 * ms, whole(100, 0)],
          [32 + 2 * ms, whole(100, 0)]
        ],
        come
      )
    for (const samples of [late(28), late(25), late(28, 2), late(28, 3)])
      expect(flagsOf(samples).map(({ kind }) => kind)).deep.equals(['pop-out'])
    expect(excused(late(28))).deep.equals([true])
    expect(excused(late(25))).deep.equals([false])
    expect(excused(late(28, 2))).deep.equals([false])
    expect(excused(late(28, 3))).deep.equals([false])
  })

  it('is a jump that is part of the way it goes, not a hop there and back', function () {
    const path = (tops: number[]): MotionSamples =>
      drawn(
        tops.map((top, index) => [index * 80, whole(top)]),
        1
      )
    const way = path([100, 100, 180, 180, 180, 180, 180, 185, 190])
    expect(flagsOf(way).length).greaterThan(0)
    expect(excused(way).every(Boolean)).equals(true)
    const nearly = path([100, 100, 100, 163.95, 164, 164])
    expect(flagsOf(nearly).length).greaterThan(0)
    expect(excused(nearly).every(Boolean)).equals(true)
    const snap = path([100, 100, 100, 164, 164, 164])
    expect(flagsOf(snap).length).greaterThan(0)
    expect(excused(snap).some(Boolean)).equals(false)
    const hop = path([100, 100, 164, 164, 100, 100])
    expect(flagsOf(hop).length).greaterThan(0)
    expect(excused(hop).some(Boolean)).equals(false)
  })

  it('is a jump most of which two late frames missed between them', function () {
    const late = (ms: number, end: number): MotionSamples =>
      drawn(
        [
          [0, whole(100)],
          [16, whole(100)],
          [16 + ms, whole(100)],
          [16 + 2 * ms, whole(163.9)],
          [32 + 2 * ms, whole(end)],
          [48 + 2 * ms, whole(end)]
        ],
        1
      )
    for (const samples of [late(36, 164), late(25, 164), late(36, 163.9)])
      expect(flagsOf(samples).length).greaterThan(0)
    expect(excused(late(36, 164)).every(Boolean)).equals(true)
    expect(excused(late(25, 164)).some(Boolean)).equals(false)
    expect(excused(late(36, 163.9)).some(Boolean)).equals(false)
  })

  it('is a jump of what is on its way out, not one that lands in sight', function () {
    const goes = (
      landed: Box,
      come = 1,
      end: Box | null = null
    ): MotionSamples =>
      drawn(
        [
          [0, whole(100)],
          [16, whole(100)],
          [96, whole(100)],
          [176, landed],
          [192, landed],
          [208, end]
        ],
        come
      )
    const jumps = (samples: MotionSamples): boolean[] =>
      flagsOf(samples)
        .filter(({ kind }) => kind === 'snap')
        .map(flag => drawnTooSlowly(flag, samples))
    const shrunk: Box = [18, 120, 0.1, 0.1, 1, 1]
    const midway = whole(118, 0.44)
    for (const landed of [midway, shrunk, whole(118)])
      expect(jumps(goes(landed)).length).greaterThan(0)
    expect(jumps(goes(midway)).every(Boolean)).equals(true)
    expect(jumps(goes(shrunk)).every(Boolean)).equals(true)
    expect(jumps(goes(whole(118))).some(Boolean)).equals(false)
    // Faded, yet there to stay, it has landed.
    expect(jumps(goes(midway, 1, midway)).length).greaterThan(0)
    expect(jumps(goes(midway, 1, midway)).some(Boolean)).equals(false)
    // Gone in the frame that draws the change, it is still a jump.
    expect(jumps(goes(midway, 3)).some(Boolean)).equals(false)
  })

  it('is a jump to where it stays only when the frames outlasted the whole ease', function () {
    const held = (ms: number, come = 1): MotionSamples =>
      drawn(
        [
          [0, whole(100)],
          [50, whole(100)],
          [50 + ms, whole(100)],
          [94 + ms, whole(164)],
          [110 + ms, whole(164)],
          [126 + ms, whole(164)]
        ],
        come
      )
    for (const samples of [held(548), held(100), held(548, 2), held(548, 3)])
      expect(flagsOf(samples).length).greaterThan(0)
    expect(excused(held(548)).every(Boolean)).equals(true)
    expect(excused(held(100)).some(Boolean)).equals(false)
    // Held up by the change itself, before it was drawn.
    expect(excused(held(548, 2)).some(Boolean)).equals(false)
    expect(excused(held(548, 3)).some(Boolean)).equals(false)
    // Two frames between them, and a page that grew before the change.
    const grown = (ms: number): MotionSamples =>
      drawn(
        [
          [0, whole(100)],
          [16, whole(100)],
          [500, whole(300)],
          [516, whole(300)],
          [516 + ms, whole(300)],
          [516 + 2 * ms, whole(266)],
          [532 + 2 * ms, whole(266)]
        ],
        3
      )
    for (const [ms, slow] of [
      [112, true],
      [80, false]
    ] as const) {
      const samples = grown(ms)
      const back = flagsOf(samples).filter(({ frames }) => frames.at(-1) === 5)
      expect(back.length).greaterThan(0)
      expect(back.every(flag => drawnTooSlowly(flag, samples))).equals(slow)
    }
  })
})

describe('a flag a spec accepts for one reason', function () {
  const left = (label: string, at = 100): MotionFlag => ({
    kind: 'pop-out',
    elements: [label],
    frames: [5, 6],
    times: [at - 16, at],
    detail: ''
  })

  it('names a line of a stats table that closes, and nothing else that leaves with it', function () {
    const all = [
      left('Freddie F'),
      left('Freddie F, AB, 3'),
      left('Freddie F, AVG, .333'),
      left('Totals'),
      left('Totals, H, 7'),
      left('ticker-text'),
      left('ticker-text-content', 140),
      left('Harbor Hawks'),
      left('FINAL'),
      { ...left('Freddie F, AB, 3'), kind: 'snap' as const }
    ]
    expect(
      all.filter(flag => tableLineLeft(flag, all)).map(f => f.elements[0])
    ).deep.equals([
      'Freddie F',
      'Freddie F, AB, 3',
      'Freddie F, AVG, .333',
      'Totals',
      'Totals, H, 7',
      'ticker-text'
    ])
    expect(tableLineLeft(left('Freddie F'), [left('Freddie F')])).equals(false)
  })
})

describe('a pill that takes its width as it comes', function () {
  const samples = (opacity: number): MotionSamples => ({
    viewport: { width: 400, height: 800 },
    tracks: {
      a: { label: 'glass-tab-pill', text: false },
      b: { label: 'glass-tab-pill', text: false }
    },
    frames: [0, 16, 32, 48].map((t, index) => ({
      t,
      boxes: {
        a: [16, 100, 103, 36, 1, 1],
        b: [16, 100, index < 2 ? 103 : 63, 36, index < 2 ? 0.1 : opacity, 1]
      }
    }))
  })
  const flag: MotionFlag = {
    kind: 'snap',
    elements: ['glass-tab-pill'],
    frames: [1, 2],
    times: [16, 32],
    edge: 'right',
    from: 119,
    to: 79,
    detail: ''
  }

  it('is not seen to while it is barely there', function () {
    expect(faintPillSized(flag, samples(0.2))).equals(true)
  })

  it('is seen to once it can be made out, and nothing else is excused', function () {
    expect(faintPillSized(flag, samples(0.5))).equals(false)
    const faint = samples(0.2)
    for (const other of [
      { edge: 'left' },
      { kind: 'pop-out' as const },
      { elements: ['glass-tab-pill', 'Info'] },
      { frames: [2, 3] },
      { frames: [] }
    ])
      expect(faintPillSized({ ...flag, ...other }, faint)).equals(false)
  })
})

describe('a selected label drawn idle as a tab joins', function () {
  /** The selected label's opacity by frame, and the frame a tab joins in. */
  const samples = (active: number[], joins = 1): MotionSamples => ({
    viewport: { width: 400, height: 800 },
    tracks: {
      face: { label: 'glass-tab-face-active', text: false },
      idle: { label: 'glass-tab-face-idle', text: false },
      text: { label: 'Info', text: true },
      tab: { label: 'glass-tab-label', text: false }
    },
    frames: active.map((opacity, index) => ({
      t: index * 16,
      boxes: {
        face: [200, 340, 26, 36, opacity, 1],
        idle: [200, 340, 26, 36, 1 - opacity, 1],
        text: [200, 349, 26, 18, opacity, 1],
        ...(index >= joins ? { tab: [200, 340, 36, 36, 0, 0] } : {})
      }
    }))
  })
  const flag = (
    kind: MotionFlag['kind'],
    label: string,
    at: number
  ): MotionFlag => ({
    kind,
    elements: [label],
    frames: [at - 1, at],
    times: [(at - 1) * 16, at * 16],
    detail: ''
  })
  const blink = samples([1, 1, 0, 1, 1])

  it('is not seen when it is for one frame', function () {
    for (const each of [
      flag('pop-out', 'glass-tab-face-active', 2),
      flag('pop-in', 'glass-tab-face-active', 3),
      flag('pop-in', 'glass-tab-face-idle', 2),
      flag('pop-out', 'glass-tab-face-idle', 3),
      flag('pop-out', 'Info', 2),
      flag('pop-in', 'Info', 3)
    ])
      expect(labelBlinked(each, blink), each.detail).equals(true)
  })

  it('is a fault for longer, for good, with no tab joining, or elsewhere', function () {
    const out = flag('pop-out', 'glass-tab-face-active', 2)
    for (const seen of [
      samples([1, 1, 0, 0, 1]),
      samples([1, 1, 0, 0, 0]),
      samples([1, 1, 0]),
      samples([1, 1, 0, 1, 1], 0),
      samples([1, 1, 0, 1, 1], 9)
    ])
      expect(labelBlinked(out, seen)).equals(false)
    for (const other of [
      { kind: 'snap' as const },
      { elements: ['FINAL'] },
      { elements: ['Info', 'FINAL'] },
      { frames: [0, 1] },
      { frames: [] }
    ])
      expect(labelBlinked({ ...out, ...other }, blink)).equals(false)
  })
})

describe('a label that a moving pill passes', function () {
  /** The pill's left edge, its opacity, and a label's left edge and colour, before and after. */
  const samples = (
    pill: [number, number],
    label: [number, number],
    active: [number, number],
    drawn = 1
  ): MotionSamples => ({
    viewport: { width: 400, height: 800 },
    tracks: {
      pill: { label: 'glass-tab-pill', text: false },
      face: { label: 'glass-tab-face-active', text: false },
      idle: { label: 'glass-tab-face-idle', text: false },
      text: { label: 'Videos', text: true },
      hero: { label: 'FINAL', text: true }
    },
    frames: [0, 1].map(index => ({
      t: index * 16,
      boxes: {
        pill: [pill[index], 340, 63, 36, drawn, 1],
        face: [label[index], 340, 46, 36, active[index], 1],
        idle: [label[index], 340, 46, 36, 1 - active[index], 1],
        text: [label[index], 349, 46, 18, active[index], 1],
        hero: [20, 100, 40, 18, active[index], 1]
      }
    }))
  })
  const flag = (
    kind: MotionFlag['kind'],
    ...elements: string[]
  ): MotionFlag => ({
    kind,
    elements,
    frames: [0, 1],
    times: [0, 16],
    detail: ''
  })
  const onto = samples([103, 136], [166, 155], [0.01, 0.98])
  const off = samples([30, 41], [45, 114], [1, 0])

  it('changes its colour as it comes onto the pill and as it leaves it', function () {
    for (const label of ['glass-tab-face-active', 'Videos']) {
      expect(pillPassed(flag('pop-in', label), onto), label).equals(true)
      expect(pillPassed(flag('pop-out', label), off), label).equals(true)
    }
    expect(pillPassed(flag('pop-out', 'glass-tab-face-idle'), onto)).equals(
      true
    )
    expect(pillPassed(flag('pop-in', 'glass-tab-face-idle'), off)).equals(true)
  })

  it('is a fault where no pill passed it, and nothing else is excused', function () {
    const face = flag('pop-in', 'glass-tab-face-active')
    for (const seen of [
      // The pill far off, over it all along, and too faint to be made out.
      samples([300, 310], [166, 155], [0, 1]),
      samples([160, 155], [166, 160], [0, 1]),
      samples([103, 136], [166, 155], [0, 1], 0.1),
      // The colour of a label on the pill, as it leaves.
      samples([30, 41], [45, 114], [0, 1])
    ])
      expect(pillPassed(face, seen)).equals(false)
    for (const other of [
      flag('pop-in', 'FINAL'),
      flag('pop-in', 'Videos', 'FINAL'),
      flag('snap', 'glass-tab-face-active'),
      { ...face, frames: [] }
    ])
      expect(pillPassed(other, onto)).equals(false)
  })
})

describe('a long name that pans as the page is watched', function () {
  /** A name's left edge every 100 ms: back to its start, and out again. */
  const lefts = [
    18, 20.4, 22.8, 25.2, 27.6, 28, 25.6, 23.2, 20.8, 18.4, 16, 13.6, 11.2, 8.8
  ]
  const samples = (at: number[], label: string): MotionSamples => ({
    viewport: { width: 400, height: 800 },
    tracks: { a: { label, text: true } },
    frames: at.map((left, index) => ({
      t: index * 100,
      boxes: { a: [left, 100, 132, 18, 1, 1] }
    }))
  })
  const panned = (at: number[], label = 'ticker-text-content'): boolean[] => {
    const seen = samples(at, label)
    return analyzeMotion(seen).map(flag => namePanned(flag, seen))
  }

  it('is no fault on its way back', function () {
    expect(panned(lefts)).deep.equals([true])
  })

  it('is a fault once it goes faster than it pans, and for any other text', function () {
    const jumped = [18, 28, ...lefts.slice(6)]
    expect(panned(jumped)).deep.equals([false])
    // On its way back as it should be, and thrown to its end later.
    expect(panned([...lefts.slice(0, 6), 8.8])).deep.equals([false])
    expect(panned(lefts, 'FINAL')).deep.equals([false])
    const seen = samples(lefts, 'ticker-text-content')
    const [flag] = analyzeMotion(seen)
    for (const other of [
      { kind: 'snap' as const },
      { edge: 'top' },
      { elements: ['ticker-text-content', 'FINAL'] },
      { to: 40 },
      { frames: [] }
    ])
      expect(namePanned({ ...flag, ...other }, seen)).equals(false)
  })
})

describe('where the names of a hero stand', function () {
  const still: NameSeen = {
    starred: false,
    changed: false,
    apart: 0,
    moved: 0,
    parted: 0,
    travelled: 0
  }
  const home = (seen: Partial<NameSeen>): string[] =>
    nameFaults([still, { ...still, ...seen }])

  it('has a star that comes or goes leave its row where it is', function () {
    const came = { starred: true, changed: true }
    expect(home({ ...came, moved: 1, travelled: 1 })).deep.equals([])
    expect(home({ ...came, moved: 1.5, travelled: 1.5 })).deep.equals([
      'home: a star moved its row by 1.5 px, over 1'
    ])
  })

  it('names one that leaves its mark, whichever of the two moves', function () {
    const came = { starred: true, changed: true }
    // The mark goes down with the row and the name stays.
    expect(home({ ...came, parted: 1.5, travelled: 1 })).deep.equals([
      'home: a name moved against its mark by 1.5 px, over 1'
    ])
    expect(home({ parted: 1.5 })).length(1)
  })

  it('has a name stand still in its column where no star comes or goes', function () {
    expect(home({ moved: 1 })).deep.equals([])
    for (const starred of [false, true])
      expect(home({ starred, moved: 1.5, travelled: 1.5 })).deep.equals([
        'home: a name moved in its column by 1.5 px, over 1'
      ])
  })

  it('names a star off its baseline, and the side it is on', function () {
    expect(
      nameFaults([{ ...still, starred: true, apart: 2 }, still])
    ).deep.equals(["away: a star off its name's baseline by 2 px, over 1"])
  })
})
