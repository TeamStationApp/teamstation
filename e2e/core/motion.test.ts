import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import {
  analyzeMotion,
  type Box,
  changedAfterFirst,
  checkMotion,
  DRAWN,
  drawnFrames,
  drawnIndexes,
  fileSafe,
  MotionError,
  type MotionFlag,
  type MotionFrame,
  type MotionPage,
  type MotionSamples,
  samplerOf,
  seriesOf,
  spreadFrames,
  stripFrames
} from './motion'

const viewport = { width: 400, height: 800 }

/** One element's boxes over frames 16 ms apart, `null` where it is not on the page. */
function samples(
  series: Record<string, Array<Box | null>>,
  text: string[] = []
): MotionSamples {
  const n = Math.max(...Object.values(series).map(s => s.length))
  const frames: MotionFrame[] = []
  for (let i = 0; i < n; i++) {
    const boxes: Record<string, Box> = {}
    for (const [label, s] of Object.entries(series))
      if (s[i] != null) boxes[label] = s[i]!
    frames.push({ t: i * 16 - 16, boxes })
  }
  const tracks = Object.fromEntries(
    Object.keys(series).map(label => [
      label,
      { label, text: text.includes(label) }
    ])
  )
  return { frames, tracks, viewport }
}

const at = (y: number, opacity = 1, h = 20, shown = 1): Box => [
  10,
  y,
  100,
  h,
  opacity,
  shown
]

describe('analyzeMotion', () => {
  it('flags a move made in one frame and settled there', () => {
    const flags = analyzeMotion(
      samples({ 'Step 2': [at(600), at(600), at(100), at(100), at(100)] })
    )
    expect(flags).to.have.length(1)
    expect(flags[0]).to.include({
      kind: 'snap',
      edge: 'top',
      from: 600,
      to: 100,
      px: 500
    })
    expect(flags[0].times).to.deep.equal([0, 16])
  })

  it('passes a move made in the frame it is faded out to nothing', () => {
    const flags = analyzeMotion(
      samples({ rows: [at(600, 0.5), at(600, 0.2), at(100, 0), at(100, 0)] })
    )
    expect(flags.filter(flag => flag.kind === 'snap')).to.have.length(0)
  })

  it('passes an eased move, however large its first step', () => {
    expect(
      analyzeMotion(
        samples({
          'Step 2': [at(981), at(981), at(323), at(310), at(290), at(290)]
        })
      )
    ).to.deep.equal([])
    // and one whose last step is large after steps the same way
    expect(
      analyzeMotion(samples({ a: [at(0), at(2), at(30), at(30)] }))
    ).to.deep.equal([])
  })

  it('passes a move drawn slower than the sampler, and flags jumps held apart', () => {
    // Drawn at half and a quarter of the sampler's rate: each position repeated.
    for (const ys of [
      [100, 100, 120, 120, 140, 140],
      [100, 100, 100, 100, 120, 120, 120, 120, 140, 140, 140, 140]
    ])
      expect(analyzeMotion(samples({ a: ys.map(y => at(y)) }))).to.deep.equal(
        []
      )
    // Held longer than a slow frame between two jumps: each one a snap.
    const held = [100, 120, 120, 120, 120, 120, 140]
    expect(
      analyzeMotion(samples({ a: held.map(y => at(y)) })).map(f => f.frames)
    ).to.deep.equal([
      [0, 1],
      [5, 6]
    ])
    // Moving back the other way after a held frame does not excuse a jump.
    expect(
      analyzeMotion(samples({ a: [100, 120, 120, 100].map(y => at(y)) })).length
    ).to.be.greaterThan(0)
  })

  it('passes a place taken while transparent, and flags the same move once it shows', () => {
    const first = (opacity: number): Box[] => [
      [10, 339, 100, 20, opacity, 1],
      [10, 351, 100, 20, 0.7, 1],
      [10, 351, 100, 20, 1, 1]
    ]
    expect(analyzeMotion(samples({ a: first(0) }))).to.deep.equal([])
    expect(
      analyzeMotion(samples({ a: first(0.3) })).map(f => f.kind)
    ).to.include('snap')
  })

  it('groups elements that jumped together into one flag', () => {
    const flags = analyzeMotion(
      samples({
        a: [at(500), at(100), at(100)],
        b: [at(540), at(140), at(140)],
        c: [at(10), at(10), at(10)]
      })
    )
    expect(flags).to.have.length(1)
    expect(flags[0].elements).to.deep.equal(['a', 'b'])
    expect(flags[0].detail).to.match(
      /^2 elements \(a, b\) jumped 400 px together/
    )
  })

  it('names the first five of a large group', () => {
    const series: Record<string, Array<Box | null>> = {}
    for (let i = 0; i < 7; i++)
      series[`e${i}`] = [at(300 + i * 30), at(100 + i * 30), at(100 + i * 30)]
    expect(analyzeMotion(samples(series))[0].detail).to.include(
      'e0, e1, e2, e3, e4 and 2 more'
    )
  })

  it('flags appearing and leaving at full opacity in one frame', () => {
    const flags = analyzeMotion(
      samples({ toast: [null, at(100), at(100), null] })
    )
    expect(flags.map(f => f.kind)).to.deep.equal(['pop-in', 'pop-out'])
  })

  it('passes a fade in and a fade out', () => {
    expect(
      analyzeMotion(
        samples({
          toast: [
            null,
            at(100, 0.1),
            at(100, 0.6),
            at(100),
            at(100, 0.4),
            at(100, 0.01),
            null
          ]
        })
      )
    ).to.deep.equal([])
  })

  it('passes a view that grows open from a clipped parent', () => {
    expect(
      analyzeMotion(
        samples({
          row: [
            at(100, 1, 20, 0),
            at(100, 1, 20, 0.3),
            at(100, 1, 20, 0.8),
            at(100)
          ]
        })
      )
    ).to.deep.equal([])
  })

  it('passes a view fading in behind a growing edge that uncovers it in one frame', () => {
    const covered = [0.2, 0.77, 0.94].map(opacity => at(100, opacity, 20, 0))
    expect(
      analyzeMotion(samples({ row: [...covered, at(100)] }))
    ).to.deep.equal([])
    // However few the frames: the last of its fade counts, nearly whole.
    expect(
      analyzeMotion(
        samples({
          row: [at(100, 0.64, 20, 0), at(100, 0.95, 20, 0), at(100)]
        })
      )
    ).to.deep.equal([])
    // One that jumped from faint to full while covered never faded.
    expect(
      analyzeMotion(
        samples({ row: [at(100, 0.2, 20, 0), at(100, 1, 20, 0), at(100)] })
      ).map(f => f.kind)
    ).to.deep.equal(['pop-in'])
  })

  it('passes a view fading out behind a shrinking edge that covers it in one frame', () => {
    const covered = [0.6, 0.2, 0.04].map(opacity => at(100, opacity, 20, 0))
    expect(
      analyzeMotion(samples({ row: [at(100), ...covered, null] }))
    ).to.deep.equal([])
    // One covered whole, that never fades, still snaps off.
    expect(
      analyzeMotion(
        samples({ row: [at(100), at(100, 1, 20, 0), at(100, 1, 20, 0), null] })
      ).map(f => f.kind)
    ).to.deep.equal(['pop-out'])
  })

  it('excuses nothing by a fade that was over, or not begun, while an edge hid it', () => {
    const kinds = (row: Box[]): string[] =>
      analyzeMotion(samples({ row })).map(f => f.kind)
    const dim = [at(100, 0.5), at(100, 0.5), at(100, 0.5)]
    const hidden = at(100, 1, 20, 0)
    // At rest at half strength, then hidden, then whole in one frame.
    expect(kinds([...dim, hidden, at(100)])).to.deep.equal(['pop-in'])
    expect(kinds([at(100), hidden, ...dim])).to.deep.equal(['pop-out'])
    // A fade behind an earlier edge is no part of this one's.
    const faint = [at(100, 0.3, 20, 0), at(100, 0.6, 20, 0)]
    expect(
      kinds([...faint, at(100, 0.9), hidden, hidden, at(100)])
    ).to.deep.equal(['pop-in'])
  })

  it('passes a fade most of which fell between two frames far apart, and flags one that shows no fade', () => {
    const slow = (row: Array<Box | null>, gap: number): string[] => {
      const s = samples({ row })
      s.frames.forEach((frame, i) => (frame.t = i * gap))
      return analyzeMotion(s).map(f => f.kind)
    }
    // Gone but for a trace, or nearly nothing yet, 100 ms apart.
    expect(slow([at(100), at(100), at(100, 0.02), null], 100)).to.deep.equal([])
    expect(slow([null, at(100, 0.01), at(100), at(100)], 100)).to.deep.equal([])
    // The same between frames a fade cannot hide between.
    expect(slow([at(100), at(100), at(100, 0.02), null], 16)).to.deep.equal([
      'pop-out'
    ])
    // Far apart, but never drawn in between.
    expect(slow([at(100), at(100), null, null], 100)).to.deep.equal(['pop-out'])
  })

  it('flags a view that is unclipped whole in one frame where it stands', () => {
    expect(
      analyzeMotion(samples({ row: [at(100, 1, 20, 0), at(100)] }))[0].kind
    ).to.equal('pop-in')
  })

  it('treats sliding in from off the viewport or a clip as a move', () => {
    // A sheet from below the window, eased: clean.
    expect(
      analyzeMotion(samples({ sheet: [at(900), at(500), at(420), at(400)] }))
    ).to.deep.equal([])
    // A row clipped below the fold that eases up into view: clean.
    expect(
      analyzeMotion(
        samples({ step: [at(1020, 1, 20, 0), at(512), at(442), at(326)] })
      )
    ).to.deep.equal([])
    // Leaving the same way, eased: clean.
    expect(
      analyzeMotion(samples({ sheet: [at(400), at(420), at(500), at(900)] }))
    ).to.deep.equal([])
  })

  it('flags a view put whole where its clip hides it in one frame, though what holds it then carries it on', () => {
    // A card's old title, drawn below the card as the card slides: 745 px in
    // one frame, then along with it.
    const flags = analyzeMotion(
      samples({
        title: [
          at(20),
          at(20),
          at(700, 1, 20, 0),
          at(730, 0.8, 20, 0),
          at(750, 0.5, 20, 0)
        ]
      })
    )
    expect(flags.map(f => f.kind)).to.deep.equal(['pop-out'])
    // Slid out of the clip, or at once from the first frame: clean.
    for (const series of [
      [at(100), at(100), at(110, 1, 20, 0.5), at(130, 1, 20, 0), null],
      [at(100), at(120), at(140, 1, 20, 0), at(150, 1, 20, 0)]
    ])
      expect(analyzeMotion(samples({ row: series }))).to.deep.equal([])
  })

  it('takes a view cut in one frame for one sliding off when what moves with it still shows', () => {
    // A tab's page slides left: what stood at the edge that cuts it is gone
    // in the first frame, 120 px on, and the rest of its row is not.
    const beside = (x: number, shown = 1): Box => [x, 294, 60, 10, 1, shown]
    const heading = [beside(80), beside(80), beside(-40, 0), beside(-55, 0)]
    const chevron = [beside(300), beside(300), beside(180), beside(165)]
    expect(analyzeMotion(samples({ heading, chevron }))).to.deep.equal([])
    // Alone in its move, it was put there.
    const still = chevron.map(() => beside(300))
    expect(
      analyzeMotion(samples({ heading, chevron: still })).map(f => f.kind)
    ).to.deep.equal(['pop-out'])
  })

  it('treats an element eased in from off the viewport, starting slowly, as a move', () => {
    // Its first frame in view shows 1 px of it: not yet drawn whole.
    expect(
      analyzeMotion(
        samples({
          sheet: [at(805), at(799), at(780), at(700), at(560), at(450), at(400)]
        })
      )
    ).to.deep.equal([])
    // Leaving the same way, its last step in view small: clean.
    expect(
      analyzeMotion(
        samples({
          sheet: [at(400), at(450), at(560), at(700), at(780), at(795), at(801)]
        })
      )
    ).to.deep.equal([])
    // Arriving whole in one frame is still flagged.
    expect(
      analyzeMotion(samples({ sheet: [at(805), at(700), at(700)] })).map(
        f => f.kind
      )
    ).to.deep.equal(['snap'])
  })

  it('passes a scale from and to zero at full opacity, and still flags a full-size one-frame entry', () => {
    // Scaled about its centre (60, 110) from a 100 x 20 box.
    const scaled = (s: number): Box => [
      60 - 50 * s,
      110 - 10 * s,
      100 * s,
      20 * s,
      1,
      1
    ]
    expect(
      analyzeMotion(
        samples({
          menu: [
            null,
            scaled(0.1),
            scaled(0.4),
            scaled(0.7),
            scaled(0.9),
            scaled(1)
          ]
        })
      )
    ).to.deep.equal([])
    expect(
      analyzeMotion(
        samples({
          menu: [scaled(1), scaled(0.9), scaled(0.6), scaled(0.2), null]
        })
      )
    ).to.deep.equal([])
    // A container whose height grows from zero, its first frames drawn at no size.
    const tall = (h: number): Box => [10, 100, 100, h, 1, 1]
    expect(
      analyzeMotion(
        samples({
          panel: [tall(0), tall(4), tall(4), tall(10), tall(16), tall(20)]
        })
      )
    ).to.deep.equal([])
    // Drawn at full size in one frame: still flagged, and so is a small one
    // that never grows.
    expect(
      analyzeMotion(samples({ menu: [null, scaled(1), scaled(1)] })).map(
        f => f.kind
      )
    ).to.deep.equal(['pop-in'])
    expect(
      analyzeMotion(
        samples({ dot: [null, scaled(0.1), scaled(0.1), scaled(0.1)] })
      ).map(f => f.kind)
    ).to.deep.equal(['pop-in'])
  })

  it('flags a tall element mounted or unmounted in one frame across the fold', () => {
    // 1000 px tall at y 300 in an 800 px window: half of it in view, and the
    // sampler's clip share counts the viewport, so it shows half too.
    const reply: Box = [10, 300, 100, 1000, 1, 0.5]
    expect(
      analyzeMotion(samples({ reply: [null, reply, reply, null] })).map(
        f => f.kind
      )
    ).to.deep.equal(['pop-in', 'pop-out'])
    // Mounted with its top in view and eased up from there: a slide, clean.
    expect(
      analyzeMotion(
        samples({
          sheet: [
            null,
            [10, 700, 100, 400, 1, 0.25],
            [10, 500, 100, 400, 1, 0.75],
            [10, 400, 100, 400, 1, 1],
            [10, 400, 100, 400, 1, 1]
          ]
        })
      )
    ).to.deep.equal([])
    // And eased back down until it unmounts at the edge: clean.
    expect(
      analyzeMotion(
        samples({
          sheet: [
            [10, 400, 100, 400, 1, 1],
            [10, 500, 100, 400, 1, 0.75],
            [10, 700, 100, 400, 1, 0.25],
            null
          ]
        })
      )
    ).to.deep.equal([])
  })

  it("flags a one-frame swap of an element's text, once", () => {
    const s: MotionSamples = {
      viewport,
      tracks: {
        '0': { label: 'Saved', text: true },
        '1': { label: 'Failed', text: true, swapOf: '0' }
      },
      frames: [
        { t: -16, boxes: { '0': at(100) } },
        { t: 0, boxes: { '1': at(100) } },
        { t: 16, boxes: { '1': at(100) } }
      ]
    }
    const flags = analyzeMotion(s)
    expect(flags).to.have.length(1)
    expect(flags[0]).to.include({ kind: 'swap' })
    expect(flags[0].elements).to.deep.equal(['Saved', 'Failed'])
    expect(flags[0].detail).to.equal(
      '"Saved" became "Failed" at full opacity in one frame'
    )
    // Changed while faded out, then faded in: no swap.
    const faded = analyzeMotion({
      ...s,
      frames: [
        { t: -16, boxes: { '0': at(100, 0.01) } },
        { t: 0, boxes: { '1': at(100, 0.01) } },
        { t: 16, boxes: { '1': at(100, 0.5) } },
        { t: 32, boxes: { '1': at(100) } }
      ]
    })
    expect(faded).to.deep.equal([])
  })

  it('calls a text that takes the place of one still fading in a swap, and a pop-in while that one hardly shows', () => {
    const ticks = (opacity: number, now = '0:12'): MotionFlag[] =>
      analyzeMotion({
        viewport,
        tracks: {
          '0': { label: 'clock', text: true, content: '0:11' },
          '1': { label: 'clock', text: true, content: now, swapOf: '0' }
        },
        frames: [
          { t: -16, boxes: { '0': at(100, opacity / 2) } },
          { t: 0, boxes: { '0': at(100, opacity) } },
          { t: 16, boxes: { '1': at(100, 0.97) } },
          { t: 32, boxes: { '1': at(100) } }
        ]
      })
    for (const opacity of [0.92, 0.5]) {
      const flags = ticks(opacity)
      expect(flags.map(f => f.kind)).to.deep.equal(['swap'])
      expect(flags[0].frames).to.deep.equal([1, 2])
      expect(flags[0].detail).to.equal(
        '"clock: 0:11" became "clock: 0:12" at full opacity in one frame'
      )
    }
    expect(ticks(0.49).map(f => f.kind)).to.deep.equal(['pop-in'])
    // The same words are no swap: they came up to full strength in one frame.
    expect(ticks(0.5, '0:11').map(f => f.kind)).to.deep.equal(['pop-in'])
  })

  it('reads frames that hold only what changed', () => {
    const s: MotionSamples = {
      viewport,
      delta: true,
      tracks: {
        a: { label: 'a', text: false },
        b: { label: 'b', text: false }
      },
      frames: [
        { t: -16, boxes: { a: at(500), b: at(10) } },
        { t: 0, boxes: { a: at(100) } },
        { t: 16 },
        { t: 32, gone: ['b'] }
      ]
    }
    expect(seriesOf(s).get('a')).to.deep.equal([
      at(500),
      at(100),
      at(100),
      at(100)
    ])
    expect(seriesOf(s).get('b')).to.deep.equal([
      at(10),
      at(10),
      at(10),
      undefined
    ])
    expect(
      analyzeMotion(s).map(f => `${f.kind} ${f.elements.join()}`)
    ).to.deep.equal(['snap a', 'pop-out b'])
  })

  it('calls a one-frame exit of something whose enter had frames an exit snap', () => {
    const entered = new Set<string>()
    expect(
      analyzeMotion(
        samples({ sheet: [null, at(100, 0.3), at(100, 0.8), at(100)] }),
        { entered }
      )
    ).to.deep.equal([])
    expect(entered.has('sheet')).to.equal(true)
    const flags = analyzeMotion(samples({ sheet: [at(100), null] }), {
      entered
    })
    expect(flags[0]).to.include({ kind: 'exit-snap' })
    expect(flags[0].detail).to.include('its enter had frames')
  })

  it('flags a move that starts the wrong way', () => {
    const flags = analyzeMotion(
      samples({ step2: [at(500), at(650), at(300), at(120), at(100)] })
    )
    expect(flags).to.have.length(1)
    expect(flags[0]).to.include({
      kind: 'backwards',
      edge: 'top',
      from: 500,
      to: 650
    })
  })

  it('flags a text leaf drawn squashed or stretched', () => {
    const flags = analyzeMotion(
      samples(
        {
          'No date windows.': [
            at(100, 1, 38),
            at(100, 1, 295),
            at(100, 1, 150),
            at(100, 1, 60),
            at(100, 1, 38)
          ]
        },
        ['No date windows.']
      )
    )
    const distort = flags.filter(f => f.kind === 'distort')
    expect(distort).to.have.length(1)
    expect(distort[0]).to.include({
      edge: 'height',
      from: 38,
      to: 295,
      px: 257
    })
  })

  it('passes a text leaf its container stretches, and measures a distortion from its first size', () => {
    // A leaf stretched across a container that grows 200 → 300 px wide.
    const stretched = [200, 225, 250, 275, 300, 300].map(
      w => [10, 100, w, 20, 1, 1] as Box
    )
    expect(
      analyzeMotion(samples({ Title: stretched }, ['Title']))
    ).to.deep.equal([])
    // Drawn past the larger of its two sizes: distorted, px from the size before.
    const past = [200, 208, 216, 224, 232, 228, 224, 220].map(
      w => [10, 100, w, 20, 1, 1] as Box
    )
    const flags = analyzeMotion(samples({ Title: past }, ['Title']))
    expect(flags).to.have.length(1)
    expect(flags[0]).to.include({
      kind: 'distort',
      edge: 'width',
      from: 200,
      to: 232,
      px: 32
    })
  })

  it('lets a container change size but not a text leaf', () => {
    expect(
      analyzeMotion(
        samples({
          card: [
            at(100, 1, 38),
            at(100, 1, 120),
            at(100, 1, 200),
            at(100, 1, 240),
            at(100, 1, 250)
          ]
        })
      )
    ).to.deep.equal([])
  })

  it('drops flags naming only ignored elements', () => {
    const s = samples({
      editor: [at(500), at(100), at(100)],
      'Step 2': [at(540), at(140), at(140)],
      gone: [at(10), null]
    })
    expect(
      analyzeMotion(s, { ignore: ['editor', /^gone$/] }).map(f => f.elements)
    ).to.deep.equal([['editor', 'Step 2']])
    expect(
      analyzeMotion(samples({ editor: [at(500), at(100), at(100)] }), {
        ignore: ['editor']
      })
    ).to.deep.equal([])
  })

  describe('an entry for a name alone', () => {
    const NAME = 'Northside'
    const only = { ignore: [{ name: NAME }] }
    /** A card called `NAME`, which draws it as its title, and what is under it. */
    const card = (
      called: Array<Box | null>,
      title: Array<Box | null>,
      more: MotionSamples['tracks'] = {},
      boxes: Record<string, Array<Box | null>> = {}
    ): MotionSamples => ({
      ...samples({ called, title, ...boxes }),
      tracks: {
        called: { label: NAME, text: false },
        title: { label: NAME, text: true },
        ...more
      }
    })
    const still = [at(110), at(110), at(110)]
    const kinds = (
      s: MotionSamples,
      opts: Parameters<typeof analyzeMotion>[1] = only
    ): string[] => analyzeMotion(s, opts).map(f => f.kind)

    it('drops the name changing at once over words that stay', () => {
      const left = card([at(100, 1, 70), null, null], still)
      expect(kinds(left, {})).to.deep.equal(['pop-out'])
      expect(kinds(left)).to.deep.equal([])
      const came = card([null, at(100, 1, 70), at(100, 1, 70)], still)
      expect(kinds(came, {})).to.deep.equal(['pop-in'])
      expect(kinds(came)).to.deep.equal([])
    })

    it('drops one name that became another only when both are accepted', () => {
      const swapped = card(
        [at(100, 1, 70), null, null],
        still,
        { next: { label: `${NAME}, 2 fields`, text: false, swapOf: 'called' } },
        { next: [null, at(100, 1, 70), at(100, 1, 70)] }
      )
      expect(kinds(swapped)).to.deep.equal(['swap'])
      const both = [{ name: NAME }, { name: `${NAME}, 2 fields` }]
      expect(kinds(swapped, { ignore: both })).to.deep.equal([])
      expect(
        kinds(swapped, { ignore: [{ name: NAME }, /2 fields$/] })
      ).to.deep.equal([])
    })

    it('keeps the same words, drawn, that vanish, appear or move at full strength', () => {
      const stays = [at(100, 1, 70), at(100, 1, 70), at(100, 1, 70)]
      const goes = [at(100, 1, 70), null, null]
      for (const [title, kind] of [
        [[at(110), null, null], 'pop-out'],
        [[null, at(110), at(110)], 'pop-in'],
        [[at(110), at(100.9), at(100.9)], 'snap']
      ] as const)
        for (const called of [stays, goes]) {
          const s = card(called, [...title])
          expect(kinds(s)).to.deep.equal([kind])
          // The plain form drops them, as it always has.
          expect(kinds(s, { ignore: [NAME] })).to.deep.equal([])
        }
    })

    it('keeps words that jump together with a name spelled alike', () => {
      const s = card(
        [at(100, 1, 70), at(80, 1, 70), at(80, 1, 70)],
        [at(110), at(90), at(90)]
      )
      const flags = analyzeMotion(s, only)
      expect(flags).to.have.length(1)
      expect(flags[0]).to.include({ kind: 'snap', from: 110, to: 90 })
    })

    it('keeps words a test id or a name is given to', () => {
      const s = card(
        still,
        still,
        {
          saved: { label: NAME, text: true, content: 'Saved' },
          failed: {
            label: NAME,
            text: true,
            content: 'Failed',
            swapOf: 'saved'
          }
        },
        { saved: [at(300), null, null], failed: [null, at(300), at(300)] }
      )
      expect(kinds(s)).to.deep.equal(['swap'])
    })

    it('keeps the words a name’s track goes on as, once they show', () => {
      const goesOn = (opacity: number): MotionSamples => {
        const s = card([at(100), at(600, opacity), at(600, opacity)], still)
        s.frames[1].drawn = { called: true }
        return s
      }
      expect(kinds(goesOn(0))).to.deep.equal([])
      expect(kinds(goesOn(1))).to.deep.equal(['snap'])
    })
  })

  it('ignores what is never on the page, and moves off the viewport', () => {
    const s = samples({ a: [null, null] })
    expect(analyzeMotion(s)).to.deep.equal([])
    expect(
      analyzeMotion(
        samples({
          far: [at(2000, 1, 20, 0), at(1500, 1, 20, 0), at(1500, 1, 20, 0)]
        })
      )
    ).to.deep.equal([])
  })
})

describe('stripFrames', () => {
  it('keeps the frame before each flag and the two after', () => {
    const shots = [0, 100, 200, 300, 400, 500].map(t => ({
      t: 1000 + t,
      data: String(t)
    }))
    const flag = {
      kind: 'snap' as const,
      elements: ['a'],
      frames: [1, 2],
      times: [150, 210],
      detail: ''
    }
    expect(stripFrames(shots, 1000, [flag]).map(f => f.data)).to.deep.equal([
      '100',
      '200',
      '300'
    ])
    // a flag after the last frame keeps the last two
    expect(
      stripFrames(shots, 1000, [{ ...flag, times: [900] }]).map(f => f.ms)
    ).to.deep.equal([400, 500])
  })
})

describe('spreadFrames', () => {
  it('spreads up to the limit from the frame before the action to the last', () => {
    const shots = [-200, -100, 0, 50, 100, 150, 200, 250, 300, 350, 400].map(
      t => ({ t: 1000 + t, data: String(t) })
    )
    expect(spreadFrames(shots, 1000, 4).map(f => f.ms)).to.deep.equal([
      0, 150, 250, 400
    ])
    // fewer frames than the limit: every one from the frame before the action
    expect(spreadFrames(shots.slice(0, 5), 1000).map(f => f.ms)).to.deep.equal([
      0, 50, 100
    ])
    // nothing after the action: every frame, which is all there is
    expect(spreadFrames(shots.slice(0, 2), 1000).map(f => f.ms)).to.deep.equal([
      -200, -100
    ])
  })
})

describe('fileSafe', () => {
  it('makes a label a file name', () => {
    expect(fileSafe('Q20 remove (motion)')).to.equal('Q20-remove-motion')
    expect(fileSafe('***')).to.equal('motion')
  })
})

/** A page that answers the sampler's calls with canned frames. */
function fakePage(
  frames: MotionFrame[],
  opts: {
    cdp?: boolean
    quiet?: number[]
    /** Answers the quiet by phase instead: one value until `reset()`, another after it. */
    phases?: { before: number; after: number }
    strip?: 'fails'
  } = {}
): MotionPage & { calls: string[]; shots: string[]; times: number[] } {
  const calls: string[] = []
  const shots: string[] = []
  const times: number[] = []
  const quiet = [...(opts.quiet ?? [1000])]
  let reset = false
  let onFrame:
    | ((e: {
        data: string
        sessionId: number
        metadata: { timestamp?: number }
      }) => void)
    | undefined
  const page: MotionPage & {
    calls: string[]
    shots: string[]
    times: number[]
  } = {
    calls,
    shots,
    times,
    evaluate: async script => {
      calls.push(script.length > 60 ? 'SAMPLER' : script)
      times.push(Date.now())
      if (script === 'performance.now()') return 1000
      if (script === 'window.__motion.reset()') reset = true
      if (script === 'window.__motion.quietFor()') {
        if (opts.phases !== undefined)
          return reset ? opts.phases.after : opts.phases.before
        return quiet.shift() ?? 1000
      }
      if (script === 'window.__motion.stop()')
        return { frames, tracks: { a: { label: 'a', text: false } }, viewport }
      return undefined
    }
  }
  if (opts.cdp === true) {
    page.createCDPSession = async () => ({
      on: (_event, cb) => {
        onFrame = cb
      },
      send: async method => {
        calls.push(method)
        if (method === 'Page.captureScreenshot')
          return {
            data: `SHOT${calls.filter(call => call === method).length}`
          }
        if (method === 'Page.startScreencast')
          onFrame?.({
            data: 'AAAA',
            sessionId: 1,
            metadata: { timestamp: Date.now() / 1000 + 0.05 }
          })
      },
      detach: async () => {
        calls.push('detach')
      }
    })
    page.browser = () => ({
      newPage: async () => {
        if (opts.strip === 'fails') throw new Error('no page for the strip')
        return {
          setContent: async (html: string) => {
            shots.push(html)
          },
          screenshot: async () => undefined,
          close: async () => undefined
        }
      }
    })
  }
  return page
}

describe('checkMotion', () => {
  const dir = (): string => mkdtempSync(join(tmpdir(), 'motion-'))
  const snapFrames = (): MotionFrame[] => [
    { t: 990, boxes: { a: at(500) } },
    { t: 1010, boxes: { a: at(100) } },
    { t: 1030, boxes: { a: at(100) } }
  ]

  it('samples around the action and writes a clean report', async () => {
    const page = fakePage(
      [
        { t: 990, boxes: { a: at(100) } },
        { t: 1010, boxes: { a: at(100) } }
      ],
      { quiet: [1000, 10, 1000] }
    )
    let acted = false
    const out = dir()
    const report = await checkMotion(
      page,
      'open the sheet',
      async () => {
        acted = true
      },
      { dir: out, quietMs: 0 }
    )
    expect(acted).to.equal(true)
    expect(report.flags).to.deep.equal([])
    expect(report.frames).to.equal(2)
    expect(report.strip).to.equal(undefined)
    const text = readFileSync(report.report, 'utf8')
    // One line, without indentation.
    expect(text.trimEnd().split('\n')).to.have.length(1)
    const written = JSON.parse(text)
    expect(written.samples.frames[0].t).to.equal(-10)
    expect(page.calls[0]).to.equal('SAMPLER')
    expect(report.settled).to.deep.equal({ before: true, after: true })
    // Nothing moved after the frame before the action: the change was never sampled.
    expect(report.changed).to.equal(false)
    expect(written.changed).to.equal(false)
  })

  it('says whether anything changed after the frame before the action', async () => {
    const report = await checkMotion(
      fakePage(snapFrames()),
      'remove',
      async () => undefined,
      { dir: dir(), quietMs: 0 }
    )
    expect(report.changed).to.equal(true)
    const still = samples({ a: [at(100), at(100), at(100)] })
    expect(changedAfterFirst(still)).to.equal(false)
    expect(changedAfterFirst(samples({ a: [at(100), at(100, 0.5)] }))).to.equal(
      true
    )
    // Coming or going counts.
    expect(changedAfterFirst(samples({ a: [null, at(100)] }))).to.equal(true)
    expect(changedAfterFirst(samples({ a: [at(100), null] }))).to.equal(true)
  })

  it('says when the page never went still, before the action or after it', async () => {
    // Never quiet for 100 ms: each wait gives up at maxMs.
    const never = fakePage(snapFrames(), { quiet: Array(100).fill(10) })
    const report = await checkMotion(never, 'spin', async () => undefined, {
      dir: dir(),
      quietMs: 100,
      maxMs: 120
    })
    expect(report.settled).to.deep.equal({ before: false, after: false })
    expect(
      JSON.parse(readFileSync(report.report, 'utf8')).settled
    ).to.deep.equal({ before: false, after: false })
    // Still before the action, moving on after it, however late a read is.
    const after = fakePage(snapFrames(), {
      phases: { before: 1000, after: 10 }
    })
    const late = await checkMotion(after, 'load', async () => undefined, {
      dir: dir(),
      quietMs: 100,
      maxMs: 400
    })
    expect(late.settled).to.deep.equal({ before: true, after: false })
  })

  it('waits for the page to be still before the action, then samples from there', async () => {
    // Still moving twice, then still: three reads of the quiet before the action.
    const page = fakePage(snapFrames(), { quiet: [0, 20, 1000] })
    await checkMotion(
      page,
      'close the menu',
      async () => {
        page.calls.push('act')
      },
      { dir: dir(), quietMs: 100 }
    )
    const before = page.calls.slice(0, page.calls.indexOf('act'))
    expect(before).to.deep.equal([
      'SAMPLER',
      'window.__motion.quietFor()',
      'window.__motion.quietFor()',
      'window.__motion.quietFor()',
      'window.__motion.reset()',
      'performance.now()'
    ])
  })

  it('counts the quiet after the action from when it returned', async () => {
    // Quiet long before a slow action: still waits the whole quiet time after it.
    const page = fakePage(snapFrames(), { quiet: [5000, 5000, 5000, 5000] })
    let returned = 0
    await checkMotion(
      page,
      'save',
      async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
        returned = Date.now()
      },
      { dir: dir(), quietMs: 150 }
    )
    const stopped = page.times[page.calls.indexOf('window.__motion.stop()')]
    expect(stopped - returned).to.be.at.least(150)
  })

  it('stops the sampler and the screencast when the action throws', async () => {
    // Without a film there is no screencast to stop.
    const plain = fakePage(snapFrames(), { cdp: true })
    await checkMotion(
      plain,
      'remove',
      async () => {
        throw new Error('no button')
      },
      { dir: dir(), quietMs: 0 }
    ).catch(() => undefined)
    expect(plain.calls.slice(-2)).to.deep.equal([
      'window.__motion && window.__motion.halt()',
      'detach'
    ])
    const page = fakePage(snapFrames(), { cdp: true })
    let error: unknown
    try {
      await checkMotion(
        page,
        'remove',
        async () => {
          throw new Error('no button')
        },
        { dir: dir(), quietMs: 0, film: true }
      )
    } catch (e) {
      error = e
    }
    expect((error as Error).message).to.equal('no button')
    expect(page.calls).to.include('window.__motion && window.__motion.halt()')
    expect(page.calls).to.not.include('window.__motion.stop()')
    expect(page.calls.slice(-2)).to.deep.equal([
      'Page.stopScreencast',
      'detach'
    ])
  })

  it('draws a strip for a flag between two photographs, and films nothing', async () => {
    const page = fakePage(snapFrames(), { cdp: true })
    const report = await checkMotion(
      page,
      'remove <window>',
      async () => {
        page.calls.push('act')
      },
      { dir: dir(), quietMs: 0 }
    )
    expect(report.flags.map(f => f.kind)).to.deep.equal(['snap'])
    expect(report.strip).to.match(/remove-window-strip\.png$/)
    expect(report).to.not.have.property('filmed')
    // Photographed at rest only: before the first sample, and after the last.
    expect(
      page.calls.filter(call => call !== 'window.__motion.quietFor()')
    ).to.deep.equal([
      'SAMPLER',
      'Page.captureScreenshot',
      'window.__motion.reset()',
      'performance.now()',
      'act',
      'window.__motion.stop()',
      'Page.captureScreenshot',
      'detach'
    ])
    const html = page.shots[0]
    expect(html).to.include('remove &lt;window>')
    const order = ['SHOT1', DRAWN, 'SHOT2'].map(text => html.indexOf(text))
    expect(order[0]).to.be.greaterThan(-1)
    expect(order).to.deep.equal([...order].sort((a, b) => a - b))
    // Each frame between the photographs says that it is drawn.
    expect(html.split('<svg')).to.have.length(4)
    expect(html.split(DRAWN)).to.have.length(4)
  })

  it('says in the strip when the page could not be photographed', async () => {
    const page = fakePage(snapFrames(), { cdp: true })
    const open = page.createCDPSession!
    page.createCDPSession = async () => ({
      ...(await open()),
      send: async () => {
        throw new Error('the page is gone')
      }
    })
    const report = await checkMotion(page, 'remove', async () => undefined, {
      dir: dir(),
      quietMs: 0
    })
    expect(report.stripError).to.equal(undefined)
    expect(page.shots[0].split('none could be taken')).to.have.length(3)
  })

  it('films a check when MOTION_FILM=1 asks for it', async () => {
    process.env.MOTION_FILM = '1'
    try {
      const page = fakePage(snapFrames(), { cdp: true })
      const report = await checkMotion(page, 'remove', async () => undefined, {
        dir: dir(),
        quietMs: 0
      })
      expect(report.filmed).to.equal(true)
      expect(page.calls).to.include('Page.startScreencast')
    } finally {
      delete process.env.MOTION_FILM
    }
  })

  it('draws a strip for a flag from the screencast', async () => {
    const page = fakePage(snapFrames(), { cdp: true })
    const report = await checkMotion(
      page,
      'remove <window>',
      async () => undefined,
      { dir: dir(), quietMs: 0, film: true }
    )
    expect(report.filmed).to.equal(true)
    expect(page.calls).to.not.include('Page.captureScreenshot')
    expect(page.shots[0]).to.not.include(DRAWN)
    expect(report.flags.map(f => f.kind)).to.deep.equal(['snap'])
    expect(report.strip).to.match(/remove-window-strip\.png$/)
    expect(page.shots[0]).to.include('remove &lt;window>')
    expect(page.calls).to.include('Page.stopScreencast')
    expect(page.calls).to.not.include(
      'window.__motion && window.__motion.halt()'
    )
  })

  it('draws a clean check its strip only with stripAlways', async () => {
    const clean = (): MotionFrame[] => [
      { t: 990, boxes: { a: at(100) } },
      { t: 1010, boxes: { a: at(100) } }
    ]
    const plain = fakePage(clean(), { cdp: true })
    const without = await checkMotion(plain, 'open', async () => undefined, {
      dir: dir(),
      quietMs: 0
    })
    expect(without.flags).to.deep.equal([])
    expect(without.strip).to.equal(undefined)
    expect(plain.shots).to.deep.equal([])
    const always = fakePage(clean(), { cdp: true })
    const drawn = await checkMotion(always, 'open', async () => undefined, {
      dir: dir(),
      quietMs: 0,
      stripAlways: true
    })
    expect(drawn.flags).to.deep.equal([])
    expect(drawn.strip).to.match(/open-strip\.png$/)
    expect(always.shots[0]).to.include('open')
  })

  it('says why a strip could not be drawn', async () => {
    const report = await checkMotion(
      fakePage(snapFrames(), { cdp: true, strip: 'fails' }),
      'remove',
      async () => undefined,
      { dir: dir(), quietMs: 0 }
    )
    expect(report.strip).to.equal(undefined)
    expect(report.stripError).to.equal('no page for the strip')
  })

  it('numbers a report whose name is taken instead of overwriting it', async () => {
    const out = dir()
    const check = async (label: string): Promise<string> =>
      (
        await checkMotion(
          fakePage(snapFrames()),
          label,
          async () => undefined,
          {
            dir: out,
            quietMs: 0
          }
        )
      ).report
    expect(await check('remove: row')).to.equal(join(out, 'remove-row.json'))
    expect(await check('remove (row)')).to.equal(join(out, 'remove-row-2.json'))
    expect(await check('remove row')).to.equal(join(out, 'remove-row-3.json'))
  })

  it('throws when strict and flagged', async () => {
    let error: unknown
    try {
      await checkMotion(
        fakePage(snapFrames()),
        'remove',
        async () => undefined,
        { dir: dir(), strict: true, quietMs: 0, maxMs: 50 }
      )
    } catch (e) {
      error = e
    }
    expect(error).to.be.instanceOf(MotionError)
    expect((error as MotionError).message).to.match(
      /motion check "remove": 1 flag/
    )
  })
})

describe('drawnFrames', () => {
  it('draws the frames around a flag, or spread over what changed', () => {
    const snapped = samples({
      a: [at(500), at(500), at(500), at(100), at(100), at(100), at(100)]
    })
    expect(drawnIndexes(snapped, analyzeMotion(snapped))).to.deep.equal([
      2, 3, 4, 5
    ])
    // Clean: the frames in which something changed, and no more than asked.
    const slid = samples({
      a: [
        at(100),
        at(100),
        ...[1, 2, 3, 4, 5, 6].map(n => at(100 + n)),
        at(106)
      ]
    })
    expect(drawnIndexes(slid, [])).to.deep.equal([2, 3, 4, 5, 6, 7])
    expect(drawnIndexes(slid, [], 3)).to.deep.equal([2, 5, 7])
    expect(drawnIndexes(samples({ a: [at(100), at(100)] }), [])).to.deep.equal(
      []
    )
  })

  it('draws what the page showed, at its strength, and marks each picture as drawn', () => {
    const s = samples(
      {
        'A & B': [at(500), at(100), at(100)],
        faint: [at(300, 0.4), at(300, 0.5), at(300, 0.6)],
        unseen: [at(200, 0), at(200, 0), at(200, 0)],
        clipped: [at(240, 1, 20, 0), at(240, 1, 20, 0), at(240, 1, 20, 0)]
      },
      ['A & B', 'unseen', 'clipped']
    )
    const pictures = drawnFrames(s, analyzeMotion(s))
    expect(pictures).to.have.length(3)
    for (const picture of pictures) {
      expect(picture).to.include(DRAWN)
      expect(picture).to.include('ms, drawn')
      expect(picture).to.include('A &amp; B')
      expect(picture).to.not.include('unseen')
      expect(picture).to.not.include('clipped')
    }
    // What a flag names is red; the rest is not.
    expect(pictures[1]).to.include('fill="#d00">A &amp; B')
    expect(pictures[1]).to.match(/<g opacity="0.5"><rect[^>]*stroke="#333"/)
  })
})

/**
 * A DOM with the sampler installed: boxes come from each element's
 * `data-rect` ("x,y,w,h"), opacity and visibility from its inline style (the
 * latter inherited, as in a browser), and animation frames run only when the
 * test calls them.
 */
function samplerDom(body: string): {
  window: JSDOM['window']
  frames: Array<() => void>
  install: (painted?: boolean, marks?: Record<string, string>) => Sampler
} {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, {
    runScripts: 'outside-only'
  })
  const { window } = dom
  const frames: Array<() => void> = []
  Object.assign(window, {
    requestAnimationFrame: (cb: () => void) => frames.push(cb),
    getComputedStyle: (el: HTMLElement) => {
      const overflow = el.style.overflow === '' ? 'visible' : el.style.overflow
      return {
        opacity: el.style.opacity === '' ? '1' : el.style.opacity,
        visibility:
          el.closest<HTMLElement>('[style*="visibility"]')?.style.visibility ??
          'visible',
        overflow,
        overflowX: overflow,
        overflowY: overflow,
        position: el.style.position === '' ? 'static' : el.style.position,
        transform: el.style.transform === '' ? 'none' : el.style.transform,
        perspective: 'none',
        filter: 'none',
        contain: 'none'
      }
    }
  })
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    const [x, y, w, h] = (this.getAttribute('data-rect') ?? '0,0,0,0')
      .split(',')
      .map(Number)
    const rect: DOMRect = {
      x,
      y,
      left: x,
      top: y,
      width: w,
      height: h,
      right: x + w,
      bottom: y + h,
      toJSON: () => ({})
    }
    return rect
  }
  const install = (
    painted = false,
    marks: Record<string, string> = {}
  ): Sampler => {
    window.eval(samplerOf(painted, marks))
    return (window as unknown as { __motion: Sampler }).__motion
  }
  return { window, frames, install }
}

describe('samplerOf', () => {
  it('reads a painted frame after the page has put right what a resize moved', () => {
    const { window, frames, install } = samplerDom(
      '<span id="pills" data-testid="pills" data-rect="0,48,300,40"></span>'
    )
    const pills = window.document.getElementById('pills')!
    const observers: Array<{ call: () => void; on: boolean }> = []
    Object.assign(window, {
      ResizeObserver: class {
        entry: { call: () => void; on: boolean }
        constructor(call: () => void) {
          this.entry = { call, on: true }
          observers.push(this.entry)
        }

        observe(): void {}
        disconnect(): void {
          this.entry.on = false
        }
      }
    })
    /** One frame of the browser: callbacks, layout, then resize observers. */
    const frame = (): void => {
      for (const callback of frames.splice(0)) callback()
      for (const { call, on } of [...observers]) if (on) call()
    }
    // The page's own: it puts the pills back where they were.
    const page = window as unknown as {
      ResizeObserver: new (call: () => void) => unknown
    }
    // eslint-disable-next-line no-new
    new page.ResizeObserver(() => {
      pills.setAttribute('data-rect', '0,48,300,40')
    })
    const shifted = (painted: boolean): string[] => {
      const motion = install(painted)
      frame()
      pills.setAttribute('data-rect', '0,90,300,40')
      frame()
      frame()
      return analyzeMotion(motion.stop()).map(({ kind }) => kind)
    }
    expect(shifted(false)).to.deep.equal([])
    expect(shifted(true)).to.deep.equal([])
    // Stopped, it leaves nothing on the page and hears nothing more.
    expect(window.document.documentElement.children).to.have.length(2)
    expect(observers.map(({ on }) => on)).to.deep.equal([
      true,
      false,
      false,
      false,
      false
    ])
  })
})

interface Sampler {
  sample: () => void
  reset: () => void
  halt: () => void
  stop: () => MotionSamples
}

/** How deep an element stands: the document's own is at 0. */
function depthOf(el: Element): number {
  let depth = 0
  for (let up = el.parentElement; up !== null; up = up.parentElement) depth++
  return depth
}

/**
 * `samplerDom` with a `ResizeObserver`, and `draw`, which draws one frame in
 * the standard's order: the frame's callbacks, then the resizes in passes,
 * each calling the observers in the order they were made, for the elements
 * whose size changed and that stand deeper than the shallowest of the pass
 * before. What is left over waits for the next frame. An element's size is
 * its `data-rect`'s, or its own width once its style makes it a block, as the
 * sampler's probes are.
 */
function resizingDom(body: string): ReturnType<typeof samplerDom> & {
  draw: (frames?: number) => void
  /** The elements observed now, by every observer not disconnected. */
  observed: () => Element[]
} {
  const dom = samplerDom(body)
  const { window, frames } = dom
  const sizeOf = (el: Element): string => {
    const rect = el.getAttribute('data-rect')
    if (rect !== null) return rect.split(',').slice(2).join()
    const { display, width } = (el as HTMLElement).style
    return display === 'block' ? width : ''
  }
  // Each observer, in the order made: what it calls, and the size it last told of each element.
  const observers: Array<{ tell: () => void; told: Map<Element, string> }> = []
  class Observer {
    private readonly told = new Map<Element, string>()
    constructor(tell: () => void) {
      observers.push({ tell, told: this.told })
    }

    observe(el: Element): void {
      // Never told yet: the first frame tells it, whatever its size.
      this.told.set(el, 'never')
    }

    disconnect(): void {
      this.told.clear()
    }
  }
  Object.assign(window, { ResizeObserver: Observer })
  const drawOne = (): void => {
    for (const run of frames.splice(0)) run()
    for (let above = -1; ;) {
      const pass = observers.flatMap(({ tell, told }) => {
        const resized = [...told.keys()].filter(
          el => depthOf(el) > above && sizeOf(el) !== told.get(el)
        )
        return resized.length === 0 ? [] : [{ tell, told, resized }]
      })
      if (pass.length === 0) return
      above = Math.min(...pass.flatMap(({ resized }) => resized.map(depthOf)))
      for (const { tell, told, resized } of pass) {
        for (const el of resized) told.set(el, sizeOf(el))
        tell()
      }
    }
  }
  return {
    ...dom,
    draw: (n = 1) => {
      for (let i = 0; i < n; i++) drawOne()
    },
    observed: () => observers.flatMap(({ told }) => [...told.keys()])
  }
}

describe('SAMPLER', () => {
  it('flags text that changes in one frame, and text that appears where there was none', () => {
    const { window, install } = samplerDom(
      '<div><span id="msg" data-rect="10,100,100,20">Saved</span><span id="err" data-rect="10,200,100,20"></span></div>'
    )
    const motion = install()
    motion.sample()
    window.document.getElementById('msg')!.textContent = 'Failed'
    window.document.getElementById('err')!.textContent = 'Network down'
    motion.sample()
    const s = motion.stop()
    expect(s.delta).to.equal(true)
    // Nothing changed in the last frame: it holds no boxes.
    expect(s.frames[2].boxes).to.equal(undefined)
    expect(Object.values(s.tracks).map(t => t.label)).to.deep.equal([
      'Saved',
      'Failed',
      'Network down'
    ])
    expect(
      analyzeMotion(s).map(f => `${f.kind}: ${f.elements.join(' → ')}`)
    ).to.deep.equal(['swap: Saved → Failed', 'pop-in: Network down'])
  })

  it('samples and judges a wordless part it is given a mark for', () => {
    const { window, install } = samplerDom(
      '<div role="radio" aria-label="Demo Hawks" data-rect="0,100,300,48"><i id="ring" data-rect="270,116,16,16"></i></div>'
    )
    const ring = window.document.getElementById('ring')!
    const marks = { 'chosen dot': '[role="radio"] > :last-child > *' }
    /** What is seen of a dot drawn at these strengths, frame by frame. */
    const drawnAt = (
      given: Record<string, string> | undefined,
      ...strengths: number[]
    ): { changed: boolean; flags: string[] } => {
      ring.innerHTML = ''
      const motion = install(false, given)
      motion.sample()
      for (const opacity of strengths) {
        ring.innerHTML = `<b style="opacity: ${opacity}" data-rect="274,120,8,8"></b>`
        motion.sample()
      }
      const samples = motion.stop()
      return {
        changed: changedAfterFirst(samples),
        flags: analyzeMotion(samples).map(
          ({ kind, elements }) => `${kind} ${elements.join()}`
        )
      }
    }
    expect(drawnAt(undefined, 0.3, 0.7, 1)).to.deep.equal({
      changed: false,
      flags: []
    })
    expect(drawnAt(marks, 0.3, 0.7, 1)).to.deep.equal({
      changed: true,
      flags: []
    })
    expect(drawnAt(marks, 1).flags).to.deep.equal(['pop-in chosen dot'])
    expect(drawnAt(marks).changed).to.equal(false)
  })

  it('gives a thing named as one that left out of sight a track of its own', () => {
    const { window, install } = samplerDom(
      '<div id="host"><span id="old" data-rect="10,900,100,20">Summer</span></div>'
    )
    const motion = install()
    motion.sample()
    window.document.getElementById('host')!.innerHTML =
      '<span style="opacity: 0" data-rect="10,100,100,20">Summer</span>'
    motion.sample()
    expect(Object.keys(motion.stop().tracks)).to.have.length(2)
  })

  it('says when a name’s track goes on as words drawn elsewhere, and back', () => {
    const { window, install } = samplerDom(
      '<div id="card" aria-label="Northside" data-rect="10,100,100,70"></div><div id="page"></div>'
    )
    const { document } = window
    const card = document.getElementById('card')!
    const page = document.getElementById('page')!
    const motion = install()
    motion.sample()
    card.setAttribute('aria-label', 'Northside, 2 fields')
    page.innerHTML = '<h2 data-rect="10,600,100,70">Northside</h2>'
    motion.sample()
    motion.sample()
    page.innerHTML = ''
    card.setAttribute('aria-label', 'Northside')
    motion.sample()
    const s = motion.stop()
    expect(s.tracks['0']).to.deep.equal({ label: 'Northside', text: false })
    expect(s.frames.map(f => f.drawn)).to.deep.equal([
      undefined,
      { '0': true },
      undefined,
      { '0': false },
      undefined
    ])
    // Put there at full strength in one frame, they are flagged; the card's
    // new name is not.
    const names = ['Northside', 'Northside, 2 fields'].map(name => ({ name }))
    const flags = analyzeMotion(s, { ignore: names })
    expect(flags.map(f => f.elements)).to.deep.equal([
      ['Northside'],
      ['Northside']
    ])
    expect(flags.map(f => f.kind)).to.deep.equal(['snap', 'snap'])
  })

  it('says so of words beside other elements, from the first frame', () => {
    const { install } = samplerDom(
      '<p data-rect="10,100,100,20">Northside <b data-rect="60,100,20,20">2</b></p>'
    )
    const motion = install()
    motion.sample()
    const s = motion.stop()
    expect(s.tracks['0']).to.deep.equal({ label: 'Northside', text: false })
    expect(s.frames.map(f => f.drawn)).to.deep.equal([{ '0': true }, undefined])
  })

  it('flags the text of a test id changing in one frame, keeping its name', () => {
    const { window, install } = samplerDom(
      '<span id="status" data-testid="status" data-rect="10,100,100,20">Saved</span>'
    )
    const motion = install()
    motion.sample()
    window.document.getElementById('status')!.textContent = 'Failed'
    motion.sample()
    const s = motion.stop()
    expect(Object.values(s.tracks)).to.deep.equal([
      { label: 'status', text: true, content: 'Saved' },
      { label: 'status', text: true, content: 'Failed', swapOf: '0' }
    ])
    const flags = analyzeMotion(s)
    expect(flags.map(f => f.kind)).to.deep.equal(['swap'])
    expect(flags[0].elements).to.deep.equal(['status', 'status'])
    expect(flags[0].detail).to.equal(
      '"status: Saved" became "status: Failed" at full opacity in one frame'
    )
  })

  it('passes a text that gives up its test id as it stands', () => {
    const { window, install } = samplerDom(
      '<span id="status" data-testid="status" data-rect="10,100,100,20">Saved</span>'
    )
    const motion = install()
    motion.sample()
    window.document.getElementById('status')!.removeAttribute('data-testid')
    motion.sample()
    const s = motion.stop()
    expect(Object.values(s.tracks)).to.deep.equal([
      { label: 'status', text: true, content: 'Saved' },
      { label: 'Saved', text: true, swapOf: '0' }
    ])
    expect(analyzeMotion(s)).to.deep.equal([])
  })

  it('flags a text under a test id drawn squashed', () => {
    const { window, install } = samplerDom(
      '<span id="status" data-testid="status" data-rect="10,100,100,20">Saved</span>'
    )
    const motion = install()
    const status = window.document.getElementById('status')!
    motion.sample()
    // Squashed by a scale and back, in steps too small to be snaps.
    for (const h of [16, 11, 16, 20]) {
      status.setAttribute('data-rect', `10,100,100,${h}`)
      motion.sample()
    }
    const flags = analyzeMotion(motion.stop())
    expect(flags.map(f => `${f.kind} ${f.edge}`)).to.deep.equal([
      'distort height'
    ])
    expect(flags[0].elements).to.deep.equal(['status'])
  })

  it('keeps the track of a node re-rendered with the same label', () => {
    const { window, install } = samplerDom(
      '<div id="list"><span data-rect="10,100,100,20">Row 1</span><span data-rect="10,120,100,20">Row 2</span></div>'
    )
    const motion = install()
    motion.sample()
    const list = window.document.getElementById('list')!
    list.innerHTML =
      '<span data-rect="10,115,100,20">Row 2</span><span data-rect="10,100,100,20">Row 1</span>'
    motion.sample()
    const s = motion.stop()
    expect(Object.keys(s.tracks)).to.deep.equal(['0', '1'])
    expect(
      seriesOf(s)
        .get('1')!
        .map(b => b?.[1])
    ).to.deep.equal([120, 115, 115])
    expect(analyzeMotion(s)).to.deep.equal([])
  })

  it('judges what appears as an arrival of its own, not as the same words that left off the screen', () => {
    const { window, install } = samplerDom(
      '<div id="sheet"><span data-rect="10,700,100,20">Mar 8</span></div><div id="page"></div>'
    )
    const motion = install()
    motion.sample()
    const sheet = window.document.getElementById('sheet')!
    // The sheet slides out past the foot of the window, then goes, as the
    // page draws the same words where they had never been.
    for (const y of [720, 760, 800]) {
      sheet.firstElementChild!.setAttribute('data-rect', `10,${y},100,20`)
      motion.sample()
    }
    sheet.innerHTML = ''
    window.document.getElementById('page')!.innerHTML =
      '<span data-rect="10,170,100,20">Mar 8</span>'
    motion.sample()
    const s = motion.stop()
    expect(Object.keys(s.tracks)).to.deep.equal(['0', '1'])
    expect(
      analyzeMotion(s).map(f => `${f.kind}: ${f.elements.join()}`)
    ).to.deep.equal(['pop-in: Mar 8'])
  })

  it('leaves a track with the copy that stands where its text did, not with the same words drawn elsewhere before it', () => {
    const { window, install } = samplerDom(
      '<div id="list"><span data-rect="10,100,100,20">Home</span></div>'
    )
    const motion = install()
    motion.sample()
    window.document.getElementById('list')!.innerHTML =
      '<span style="opacity: 0" data-rect="10,174,100,20">Home</span><span style="opacity: 0" data-rect="10,100,100,20">Home</span><span data-rect="10,100,100,20">Home</span>'
    motion.sample()
    const s = motion.stop()
    expect(
      seriesOf(s)
        .get('0')!
        .map(b => b?.[1])
    ).to.deep.equal([100, 100, 100])
    expect(analyzeMotion(s)).to.deep.equal([])
  })

  it('lists no more than 2,500 pairs in a frame, and still leaves each copy its track', () => {
    const { window, install } = samplerDom('<div id="list"></div>')
    const list = window.document.getElementById('list')!
    const span = (words: string, x: number, y: number, opacity = 1): string =>
      `<span style="opacity: ${opacity}" data-rect="${x},${y},20,10">${words}</span>`
    const copies = (words: string, n: number, top: number): string[] =>
      Array.from({ length: n }, (_, i) =>
        span(words, (i % 30) * 30, top + Math.floor(i / 30) * 20)
      )
    // 300 copies make 90,000 pairs, which never fit. The 40 of Seat fit,
    // 1,600, and leave no room for the 40 of Bench.
    const all = [
      copies('Row', 300, 0),
      copies('Seat', 40, 300),
      copies('Bench', 40, 400)
    ]
    list.innerHTML = all.flat().join('') + span('Home', 10, 600)
    const sorted: number[] = []
    const pageArray = window.eval('Array.prototype') as unknown[]
    const sort = pageArray.sort
    pageArray.sort = function (this: unknown[], by) {
      sorted.push(this.length)
      return sort.call(this, by)
    }
    const motion = install()
    motion.sample()
    sorted.length = 0
    // Drawn anew in place, in another order, with a copy more of Row that
    // finds no track left, and Home as faint copies before the full one.
    list.innerHTML =
      all.flatMap(some => [...some.slice(20), ...some.slice(0, 20)]).join('') +
      span('Row', 10, 500, 0) +
      span('Home', 10, 674, 0) +
      span('Home', 10, 600, 0) +
      span('Home', 10, 600)
    motion.sample()
    expect(sorted).to.deep.equal([1600 + 3])
    const s = motion.stop()
    const series = seriesOf(s)
    // 381 texts, then the copy more of Row and the two faint ones of Home.
    expect(Object.keys(s.tracks)).to.have.length(381 + 3)
    for (let id = 0; id < 381; id++) {
      const [before, ...after] = series.get(String(id))!
      expect(after, s.tracks[id].label).to.deep.equal([before, before])
    }
    expect(analyzeMotion(s)).to.deep.equal([])
  })

  it('gives a hidden element a new track when it is drawn again', () => {
    const { window, install } = samplerDom(
      '<div id="a" data-testid="tab" data-rect="10,100,100,20"></div><div id="list"></div>'
    )
    const motion = install()
    motion.sample()
    const a = window.document.getElementById('a')!
    // Hidden (display: none) while a node of the same name appears nearby.
    a.setAttribute('data-rect', '0,0,0,0')
    window.document.getElementById('list')!.innerHTML =
      '<div data-testid="tab" data-rect="10,104,100,20"></div>'
    motion.sample()
    // Drawn again where it was, beside the new node.
    a.setAttribute('data-rect', '10,100,100,20')
    motion.sample()
    const s = motion.stop()
    expect(Object.keys(s.tracks)).to.deep.equal(['0', '1'])
    const ys = (id: string): Array<number | undefined> =>
      seriesOf(s)
        .get(id)!
        .map(b => b?.[1])
    // The new node keeps the track it took; the shown element is a new one.
    expect(ys('0')).to.deep.equal([100, 104, 104, 104])
    expect(ys('1')).to.deep.equal([undefined, undefined, 100, 100])
    expect(
      analyzeMotion(s).map(f => `${f.kind}: ${f.elements.join()}`)
    ).to.deep.equal(['pop-in: tab'])
  })

  it('clips a fixed element by the viewport, not by its scrolling ancestors', () => {
    const { window, install } = samplerDom(
      '<div style="overflow: auto" data-rect="0,0,400,50"><div id="host"></div></div>' +
        '<div style="overflow: hidden; transform: translateX(0)" data-rect="0,0,400,50"><div id="held"></div></div>'
    )
    const motion = install()
    motion.sample()
    // A notice bar drawn whole at the foot of the viewport, in one frame.
    window.document.getElementById('host')!.innerHTML =
      '<div data-testid="notice" style="position: fixed" data-rect="0,700,400,40"></div>'
    // Under a transformed ancestor, which holds it, that ancestor clips it.
    window.document.getElementById('held')!.innerHTML =
      '<div data-testid="held" style="position: fixed" data-rect="0,700,400,40"></div>'
    motion.sample()
    const s = motion.stop()
    const shownOf = (label: string): number | undefined => {
      const id = Object.keys(s.tracks).find(k => s.tracks[k].label === label)!
      return seriesOf(s).get(id)![1]?.[5]
    }
    expect(shownOf('notice')).to.equal(1)
    expect(shownOf('held')).to.equal(0)
    expect(
      analyzeMotion(s).map(f => `${f.kind}: ${f.elements.join()}`)
    ).to.deep.equal(['pop-in: notice'])
  })

  it('counts what the page hides, by its own visibility or that of what holds it', () => {
    const { window, install } = samplerDom(
      '<div id="card" style="visibility: hidden; opacity: 0.94"><span data-rect="10,100,100,20">Card</span>' +
        '<span style="visibility: visible" data-rect="10,130,100,20">Shown</span></div>'
    )
    const motion = install()
    motion.sample()
    const card = window.document.getElementById('card')!
    card.style.opacity = '1'
    motion.sample()
    card.style.visibility = 'visible'
    motion.sample()
    const s = motion.stop()
    const strengths = (label: string): Array<number | undefined> => {
      const id = Object.keys(s.tracks).find(k => s.tracks[k].label === label)!
      return seriesOf(s)
        .get(id)!
        .slice(0, 3)
        .map(b => b?.[4])
    }
    expect(strengths('Card')).to.deep.equal([0, 0, 1])
    expect(strengths('Shown')).to.deep.equal([0.94, 1, 1])
    // Hidden until its fade was over: the page showed none of it.
    expect(
      analyzeMotion(s).map(f => `${f.kind}: ${f.elements.join()}`)
    ).to.deep.equal(['pop-in: Card'])
  })

  it('stops a sampler left running before installing another', () => {
    const { frames, install } = samplerDom(
      '<span data-rect="10,100,100,20">Saved</span>'
    )
    install()
    install()
    expect(frames).to.have.length(2)
    // The first sampler's next frame finds it halted and asks for no other.
    frames[0]()
    expect(frames).to.have.length(2)
    frames[1]()
    expect(frames).to.have.length(3)
  })

  it('reads each frame in its callback on a page with no ResizeObserver', () => {
    const { window, frames, install } = samplerDom(
      '<span data-rect="10,100,100,20">Saved</span>'
    )
    const motion = install()
    expect(window.document.documentElement.children).to.have.length(2)
    motion.reset()
    for (let i = 0; i < 3; i++) frames.shift()!()
    // The reset's own, one a frame, and the stop's own.
    expect(motion.stop().frames).to.have.length(5)
  })

  describe('with a ResizeObserver', () => {
    const nested = (levels: number, inner: string): string =>
      '<div>'.repeat(levels) + inner + '</div>'.repeat(levels)

    /**
     * A page whose row stands at 300, with an element 10 levels down and one
     * 25 down whose resizes move it, the sampler reset on it, and where each
     * frame since drew the row.
     */
    function rowPage(): {
      motion: Sampler
      window: JSDOM['window']
      draw: (frames?: number) => void
      /** Resizes an element, `a` for the one 10 levels down, `b` for the one 25 down. */
      resize: (id: 'a' | 'b') => void
      move: (y: number) => void
      /** Calls `then` at each resize of the element, not at the first call an observer always gets. */
      onResize: (id: 'a' | 'b', then: () => void) => void
      drawnAt: number[]
    } {
      const { window, install, draw } = resizingDom(
        nested(10, '<div id="a" data-rect="0,0,20,20"></div>') +
          nested(25, '<div id="b" data-rect="0,0,20,20"></div>') +
          '<div id="row" data-rect="20,300,200,40">Row</div>'
      )
      const el = (id: string): Element => window.document.getElementById(id)!
      const motion = install()
      draw(3)
      motion.reset()
      const drawnAt: number[] = []
      return {
        motion,
        window,
        draw: (n = 1) => {
          for (let i = 0; i < n; i++) {
            draw()
            drawnAt.push(el('row').getBoundingClientRect().top)
          }
        },
        resize: id => {
          el(id).setAttribute('data-rect', '0,0,20,24')
        },
        move: y => {
          el('row').setAttribute('data-rect', `20,${y},200,40`)
        },
        onResize: (id, then) => {
          let calls = 0
          const { ResizeObserver } = window as unknown as {
            ResizeObserver: new (tell: () => void) => {
              observe: (el: Element) => void
            }
          }
          new ResizeObserver(() => {
            if (calls++ > 0) then()
          }).observe(el(id))
        },
        drawnAt
      }
    }

    /** Where each recorded frame has the row. */
    const recorded = (s: MotionSamples): Array<number | undefined> => {
      const id = Object.keys(s.tracks).find(k => s.tracks[k].label === 'Row')!
      return seriesOf(s)
        .get(id)!
        .map(b => b?.[1])
    }

    const flagged = (s: MotionSamples): string[] =>
      analyzeMotion(s).map(f => `${f.kind}: ${f.elements.join()}`)

    it('does not record a place that a later observer puts right before the paint', () => {
      const { motion, draw, resize, move, onResize, drawnAt } = rowPage()
      onResize('b', () => {
        move(300)
      })
      draw(2)
      resize('b')
      move(340)
      draw(3)
      const s = motion.stop()
      expect(drawnAt).to.deep.equal([300, 300, 300, 300, 300])
      expect(recorded(s)).to.deep.equal([300, ...drawnAt, 300])
      expect(flagged(s)).to.deep.equal([])
    })

    it('times a frame by its callbacks, however long its layout takes', () => {
      const { motion, window, draw, resize, onResize } = rowPage()
      let now = 1000
      Object.defineProperty(window.performance, 'now', { value: () => now })
      onResize('b', () => {
        now += 40
      })
      draw()
      const times: number[] = []
      for (const slow of [false, true, false]) {
        now += 16
        times.push(now)
        if (slow) resize('b')
        draw()
      }
      const { frames } = motion.stop()
      expect(frames.slice(-4, -1).map(({ t }) => t)).to.deep.equal(times)
    })

    it('flags a place put right a frame late', () => {
      const { motion, draw, move, drawnAt } = rowPage()
      draw(2)
      move(340)
      draw()
      move(300)
      draw(2)
      const s = motion.stop()
      expect(drawnAt).to.deep.equal([300, 300, 340, 300, 300])
      expect(recorded(s)).to.deep.equal([300, ...drawnAt, 300])
      expect(flagged(s)).to.deep.equal(['snap: Row', 'snap: Row'])
    })

    it('leaves to the next frame what the browser would, and flags the jump drawn until then', () => {
      const { motion, draw, resize, move, onResize, drawnAt } = rowPage()
      // The row is put right by an observer of an element above the one whose
      // resize moved it: the same frame has no pass left for it.
      onResize('a', () => {
        move(300)
      })
      onResize('b', () => {
        move(340)
        resize('a')
      })
      draw(2)
      resize('b')
      draw(3)
      const s = motion.stop()
      expect(drawnAt).to.deep.equal([300, 300, 340, 300, 300])
      expect(recorded(s)).to.deep.equal([300, ...drawnAt, 300])
      expect(flagged(s)).to.deep.equal(['snap: Row', 'snap: Row'])
    })

    it('records each frame once after a reset', () => {
      const { motion, draw } = rowPage()
      draw(4)
      // The reset's own, one a frame, and the stop's own.
      expect(motion.stop().frames).to.have.length(6)
    })

    it('keeps its probe unseen, off the body and out of the tracks, and takes it away', () => {
      for (const end of ['stop', 'halt'] as const) {
        const { window, install, draw, observed } = resizingDom(
          '<span data-rect="10,100,100,20">Saved</span>'
        )
        const { body, documentElement } = window.document
        let unwatched = 0
        window.MutationObserver.prototype.disconnect = () => {
          unwatched++
        }
        const motion = install()
        draw(2)
        expect(unwatched).to.equal(0)
        const probe = documentElement.lastElementChild as HTMLElement
        expect(probe).to.not.equal(body)
        expect(body.children).to.have.length(1)
        expect(observed()).to.have.length(2)
        for (const el of observed()) expect(probe.contains(el)).to.equal(true)
        const { position, width, height, visibility, pointerEvents } =
          probe.style
        expect({ position, width, height, visibility, pointerEvents }).to.eql({
          position: 'fixed',
          width: '1px',
          height: '0px',
          visibility: 'hidden',
          pointerEvents: 'none'
        })
        if (end === 'stop')
          expect(
            Object.values(motion.stop().tracks).map(t => t.label)
          ).to.deep.equal(['Saved'])
        else motion.halt()
        expect(observed()).to.deep.equal([])
        expect(unwatched).to.equal(1)
        expect(documentElement.lastElementChild).to.equal(body)
        // Nothing of it runs on.
        draw()
        draw()
        expect(documentElement.lastElementChild).to.equal(body)
      }
    })

    it('leaves one probe and one running sampler after a second install', () => {
      const { window, frames, install, draw, observed } = resizingDom(
        '<span data-rect="10,100,100,20">Saved</span>'
      )
      install()
      draw(2)
      const motion = install()
      draw(2)
      expect(window.document.documentElement.children).to.have.length(3)
      expect(observed()).to.have.length(2)
      expect(frames).to.have.length(1)
      motion.reset()
      draw(3)
      expect(motion.stop().frames).to.have.length(5)
    })

    it('records a frame that also resizes an element deeper than its probes', () => {
      const { window, install, draw } = resizingDom(
        nested(300, '<div id="deepest" data-rect="0,0,20,20"></div>')
      )
      const deepest = window.document.getElementById('deepest')!
      const { ResizeObserver } = window as unknown as {
        ResizeObserver: new (tell: () => void) => {
          observe: (el: Element) => void
        }
      }
      new ResizeObserver(() => undefined).observe(deepest)
      const motion = install()
      draw(2)
      motion.reset()
      for (const h of [21, 22, 23]) {
        deepest.setAttribute('data-rect', `0,0,20,${h}`)
        draw()
      }
      expect(motion.stop().frames).to.have.length(5)
    })

    it('reads a body that replaced the one it was installed on', () => {
      const { window, install, draw } = resizingDom(
        '<span data-rect="10,100,100,20">Saved</span>'
      )
      const { document } = window
      const motion = install()
      draw(2)
      motion.reset()
      const body = document.createElement('body')
      body.innerHTML = '<span data-rect="10,100,100,20">Signed out</span>'
      document.body.replaceWith(body)
      draw()
      const s = motion.stop()
      const id = Object.keys(s.tracks).find(
        k => s.tracks[k].label === 'Signed out'
      )!
      expect(seriesOf(s).get(id)!.map(Boolean)).to.deep.equal([
        false,
        true,
        true
      ])
    })

    it('answers for a page that draws no frame', () => {
      const { motion } = rowPage()
      const s = motion.stop()
      expect(s.frames).to.have.length(2)
      expect(changedAfterFirst(s)).to.equal(false)
    })
  })
})
