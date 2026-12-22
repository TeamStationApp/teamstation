import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { snapsOf, unexplained } from './lateFrames'
import {
  analyzeMotion,
  type Box,
  type MotionReport,
  type MotionSamples
} from './motion'

const at = (y: number, opacity: number): Box => [16, y, 200, 40, opacity, 1]
/** A box in each frame at one place, with these opacities; `-` is off the page. */
const fades = (
  y: number,
  ...opacities: Array<number | '-'>
): Array<Box | undefined> =>
  opacities.map(one => (one === '-' ? undefined : at(y, one)))

type Tracks = Record<string, Array<Box | undefined>>

/** Tracks named `label` or `label#2`, in frames these many ms apart. */
function samplesOf(gaps: number[], tracks: Tracks): MotionSamples {
  let t = 0
  const names = Object.keys(tracks)
  return {
    viewport: { width: 402, height: 874 },
    tracks: Object.fromEntries(
      names.map(name => [name, { label: name.split('#')[0], text: false }])
    ),
    frames: [0, ...gaps].map((gap, i) => ({
      t: (t += gap),
      boxes: Object.fromEntries(
        names.flatMap(name => {
          const box = tracks[name][i]
          return box === undefined ? [] : [[name, box]]
        })
      )
    }))
  }
}

/** What the checker flags, and what of it stays flagged. */
function judged(
  gaps: number[],
  tracks: Tracks,
  reducedMotion = false
): { flagged: string[]; left: string[] } {
  const samples = samplesOf(gaps, tracks)
  const flags = analyzeMotion(samples, { reducedMotion })
  const told = (list: typeof flags): string[] =>
    list.map(({ kind, elements }) => `${kind} ${elements.join()}`)
  return { flagged: told(flags), left: told(unexplained(flags, samples)) }
}

const EVEN = [16, 16, 16, 16, 16, 16, 16]
const LATE = [16, 16, 47, 16, 16, 16, 16]

describe('unexplained', () => {
  for (const reduced of [false, true])
    describe(reduced ? 'with Reduce Motion' : 'with motion on', () => {
      // Gone between two frames, still in the page, and back through a fade.
      const across = { Save: fades(400, 1, 1, 1, 0, 0, 0.33, 0.83, 1) }

      it('takes a fade across whose first half fell in a late frame for one', () => {
        expect(judged(LATE, across, reduced)).deep.equals({
          flagged: ['pop-out Save'],
          left: []
        })
      })

      it('flags the same going when every frame was drawn', () => {
        expect(judged(EVEN, across, reduced).left).deep.equals(['pop-out Save'])
      })

      it('looks at the frame before too, which the page drew late', () => {
        expect(
          judged([16, 47, 16, 16, 16, 16, 16], across, reduced).left
        ).deep.equals([])
        expect(
          judged([47, 16, 16, 16, 16, 16, 16], across, reduced).left
        ).deep.equals(['pop-out Save'])
      })

      it('counts the time lost over both frames, not a jitter of one', () => {
        expect(
          judged([16, 21, 21, 16, 16, 16, 16], across, reduced).left
        ).deep.equals([])
        expect(
          judged([16, 18, 20, 16, 16, 16, 16], across, reduced).left
        ).deep.equals(['pop-out Save'])
      })

      it('takes a fade across whose second half fell in a late frame for one', () => {
        const back = { Save: fades(400, 1, 0.6, 0, 1, 1, 1, 1, 1) }
        expect(judged(LATE, back, reduced)).deep.equals({
          flagged: ['pop-in Save'],
          left: []
        })
        expect(judged(EVEN, back, reduced).left).deep.equals(['pop-in Save'])
      })

      it('flags what leaves the page or comes into it whole in a late frame', () => {
        expect(
          judged(LATE, { Saved: fades(400, 1, 1, 1, '-', '-', '-', '-', '-') })
            .left
        ).deep.equals(['pop-out Saved'])
        expect(
          judged(
            LATE,
            { Saved: fades(400, '-', '-', '-', 1, 1, 1, 1, 1) },
            reduced
          ).left
        ).deep.equals(['pop-in Saved'])
        // Though it fades in again soon after.
        expect(
          judged(
            LATE,
            { Saved: fades(400, 1, 1, 1, '-', '-', 0.4, 0.8, 1) },
            reduced
          ).left
        ).deep.equals(['pop-out Saved'])
      })

      it('flags what is hidden or shown at once, and never seen to fade', () => {
        expect(
          judged(LATE, { Note: fades(400, 1, 1, 1, 0, 0, 0, 0, 0) }, reduced)
            .left
        ).deep.equals(['pop-out Note'])
        expect(
          judged(LATE, { Note: fades(400, 0, 0, 0, 1, 1, 1, 1, 1) }, reduced)
            .left
        ).deep.equals(['pop-in Note'])
        // A fade in long before says nothing of how it went, nor one much later.
        expect(
          judged(LATE, { Note: fades(400, 0, 0.5, 1, 0, 0, 0, 0, 0) }, reduced)
            .left
        ).deep.equals(['pop-out Note'])
        expect(
          judged(
            [16, 16, 47, 16, 400, 16, 16],
            { Note: fades(400, 1, 1, 1, 0, 0, 0.5, 1, 1) },
            reduced
          ).left
        ).deep.equals(['pop-out Note'])
      })

      it('is not told by another of the same name that fades', () => {
        expect(
          judged(
            LATE,
            {
              Save: fades(400, 1, 1, 1, 0, 0, 0, 0, 0),
              'Save#2': fades(500, 1, 1, 1, 0.5, 0.2, 0, 0, 0)
            },
            reduced
          ).left
        ).deep.equals(['pop-out Save'])
      })

      it('takes an old value for fading with the new one over it, and not alone', () => {
        const old = fades(400, 1, 1, 1, 0, '-', '-', '-', '-')
        const fresh = (y: number): Array<Box | undefined> =>
          fades(y, '-', 0, 0, 0.98, 1, 1, 1, 1)
        expect(
          judged(LATE, { 'Not set': old, Address: fresh(400) }, reduced)
        ).deep.equals({
          flagged: ['pop-out Not set', 'pop-in Address'],
          left: []
        })
        // The new one elsewhere, come at once itself, or in frames all drawn.
        expect(
          judged(LATE, { 'Not set': old, Address: fresh(600) }, reduced).left
        ).deep.equals(['pop-out Not set'])
        expect(
          judged(
            LATE,
            {
              'Not set': old,
              Address: fades(400, '-', 0, 0, 1, 1, 1, 1, 1)
            },
            reduced
          ).left
        ).deep.equals(['pop-out Not set', 'pop-in Address'])
        expect(
          judged(EVEN, { 'Not set': old, Address: fresh(400) }, reduced).left
        ).deep.equals(['pop-out Not set'])
      })

      it('flags content that moves at once, however late the frame', () => {
        const jumps = [400, 400, 400, 431, 431, 431, 431, 431]
        expect(
          judged(LATE, { Card: jumps.map(y => at(y, 1)) }, reduced).left
        ).deep.equals(['snap Card'])
        // With the rest of the page, and one of them faded.
        expect(
          judged(LATE, {
            Card: jumps.map(y => at(y, 1)),
            Title: jumps.map(y => at(y + 10, 0.5))
          }).left
        ).deep.equals(['snap Card,Title'])
      })
    })

  it('takes what is cut off in the frame that holds it half faded for fading', () => {
    const mark = fades(400, 1, 1, 1, 0.25, 0.11, 0.02, 0, 0)
    for (const box of mark.slice(3)) box![5] = 0
    expect(judged(LATE, { 'radio-mark-on': mark })).deep.equals({
      flagged: ['pop-out radio-mark-on'],
      left: []
    })
    // Cut off at full strength, it went at once.
    const cut = fades(400, 1, 1, 1, 1, 1, 1, 1, 1)
    for (const box of cut.slice(3)) box![5] = 0
    expect(judged(LATE, { 'radio-mark-on': cut }).left).deep.equals([
      'pop-out radio-mark-on'
    ])
  })

  describe('an old label that goes with its new one', () => {
    const old = [
      at(400, 1),
      at(400, 0.34),
      at(400, 0.05),
      at(431, 0),
      ...Array<undefined>(4).fill(undefined)
    ]
    const fresh = (...ys: number[]): Array<Box | undefined> =>
      ys.map((y, i) => at(y, [0, 0, 0, 0.2, 0.5, 0.8, 1, 1][i]))
    const eases = fresh(400, 400, 400, 431, 467, 475, 478, 479)

    it('was easing, when the new one goes on the same way', () => {
      for (const gaps of [LATE, EVEN])
        expect(judged(gaps, { Save: old, 'Save#2': eases })).deep.equals({
          flagged: ['snap Save'],
          left: []
        })
    })

    it('jumped, when the new one stops there, goes back or lies elsewhere', () => {
      const stops = fresh(400, 400, 400, 431, 431, 431, 431, 431)
      expect(judged(LATE, { Save: old, New: stops }).left).deep.equals([
        'snap Save,New'
      ])
      expect(
        judged(LATE, { Save: old, 'Save#2': eases.map(b => away(b)) }).left
      ).deep.equals(['snap Save'])
    })

    it('jumped, when it stood solid', () => {
      const solid = [at(400, 1), at(400, 1), at(400, 1), ...old.slice(3)]
      expect(judged(LATE, { Save: solid, 'Save#2': eases }).left).to.include(
        'snap Save'
      )
    })
  })

  it('leaves every other kind of flag', () => {
    const samples = samplesOf(LATE, { Save: fades(400, 1, 1, 1, 0, 0, 0.5) })
    const swap = {
      kind: 'swap' as const,
      elements: ['Save'],
      frames: [2, 3],
      times: [],
      detail: ''
    }
    expect(unexplained([swap], samples)).deep.equals([swap])
  })
})

/** The same box, across the page. */
function away(box: Box | undefined): Box | undefined {
  return box === undefined
    ? undefined
    : [300, box[1], 60, box[3], box[4], box[5]]
}

describe('snapsOf', () => {
  it("reads the frames of a report's own file", () => {
    const dir = mkdtempSync(join(tmpdir(), 'late-frames-'))
    try {
      const report = join(dir, 'report.json')
      const told = (gaps: number[]): number => {
        const samples = samplesOf(gaps, {
          Save: fades(400, 1, 1, 1, 0, 0, 0.33, 0.83, 1)
        })
        writeFileSync(report, JSON.stringify({ samples }))
        const flags = analyzeMotion(samples)
        return snapsOf({ flags, report } as unknown as MotionReport).length
      }
      expect(told(LATE)).equals(0)
      expect(told(EVEN)).equals(1)
      expect(
        snapsOf({ flags: [], report: 'none' } as unknown as MotionReport)
      ).deep.equals([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
