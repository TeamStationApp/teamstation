import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Box, MotionSamples } from '../../core/motion'
import { BlockedError } from '../../core/result'
import {
  drawThenJudge,
  firstShown,
  firstShownFlag,
  HOLDER,
  MARKED,
  markerProblems,
  placesOf
} from './markerPlaces'

const FRAMES = 6
const MS = 16

type Series = Array<Box | undefined>

/** Each position's resting place in the field. */
const restOf = (position: string): { x: number; y: number } => {
  const index = MARKED.indexOf(position)
  return { x: 20 + index * 40, y: 300 + index * 10 }
}

const box = (x: number, y: number, opacity = 1, shown = 1): Box => [
  x,
  y,
  30,
  20,
  opacity,
  shown
]

/** Full frames of a field that stands `slide[i]` px down, its markers at rest in it. */
function opening({
  slide = [],
  changed = {},
  extra = []
}: {
  slide?: number[]
  /** A position's boxes, by frame, in place of those at rest. */
  changed?: Record<string, Series>
  extra?: Array<{ label: string; boxes: Series }>
} = {}): MotionSamples {
  const at = Array.from({ length: FRAMES }, (_, i) => i)
  const rows: Array<{ label: string; boxes: Series }> = [
    {
      label: HOLDER,
      boxes: at.map(i => [0, slide[i] ?? 0, 402, 874, 1, 1])
    },
    ...MARKED.map(position => {
      const { x, y } = restOf(position)
      return {
        label: `Assign ${position}`,
        boxes: changed[position] ?? at.map(i => box(x, y + (slide[i] ?? 0)))
      }
    }),
    ...extra
  ]
  return {
    frames: at.map(i => ({
      t: i * MS,
      boxes: Object.fromEntries(
        rows.flatMap(({ boxes }, id) => {
          const one = boxes[i]
          return one === undefined ? [] : [[String(id), one]]
        })
      )
    })),
    tracks: Object.fromEntries(
      rows.map(({ label }, id) => [String(id), { label, text: false }])
    ),
    viewport: { width: 402, height: 874 }
  }
}

/** A position's boxes at rest, but for those `other` gives by frame. */
const rested = (
  position: string,
  other: Record<number, Box | undefined>
): Series => {
  const { x, y } = restOf(position)
  return Array.from({ length: FRAMES }, (_, i) =>
    i in other ? other[i] : box(x, y)
  )
}

describe('where the empty positions’ markers stand as a game opens', function () {
  it('finds nothing wrong with markers that stand still, or ride with a field that slides in', function () {
    expect(markerProblems(opening())).deep.equals([])
    expect(
      markerProblems(opening({ slide: [800, 420, 160, 40, 5, 0] }))
    ).deep.equals([])
  })

  it('names a marker drawn away from its place for one frame, with the time and the distance', function () {
    const { x, y } = restOf('P')
    const samples = opening({
      changed: { P: rested('P', { 0: undefined, 1: box(x, y - 90) }) }
    })
    expect(markerProblems(samples)).deep.equals([
      'P was drawn 90 px from its resting place at 16 ms'
    ])
  })

  it('allows a pixel on either axis, and ignores a marker that is not drawn', function () {
    const { x, y } = restOf('SS')
    const samples = opening({
      changed: {
        SS: rested('SS', {
          0: box(x, y - 90, 0),
          1: box(x + 1, y - 1),
          2: [x, y - 90, 0, 0, 1, 0]
        })
      }
    })
    expect(markerProblems(samples)).deep.equals([])
  })

  it('names a second copy of a marker that fades away from its place', function () {
    const { x, y } = restOf('C')
    const samples = opening({
      extra: [
        {
          label: 'Assign C',
          boxes: [undefined, box(x, y - 40, 0.6), box(x, y - 40, 0.2)]
        }
      ]
    })
    expect(markerProblems(samples)).deep.equals([
      'C was drawn 40 px from its resting place at 16 ms',
      'C was drawn 40 px from its resting place at 32 ms'
    ])
  })

  it('names a position never drawn, one gone by the last frame, and a missing field', function () {
    const samples = opening({
      changed: { LF: [], RF: rested('RF', { [FRAMES - 1]: undefined }) }
    })
    expect(markerProblems(samples)).deep.equals([
      'LF was never drawn',
      'RF is gone by the last frame'
    ])
    const { tracks, ...rest } = opening()
    expect(
      markerProblems({
        ...rest,
        tracks: { ...tracks, 0: { label: 'another', text: false } }
      })
    ).deep.equals([`${HOLDER} is not drawn in the last frame`])
  })

  it('gives a track’s places in its holder by frame', function () {
    const samples = opening({
      slide: [100, 50],
      extra: [
        { label: 'notice', boxes: [undefined, box(12, 139), box(12, 76)] }
      ]
    })
    expect(placesOf(samples, 'notice', HOLDER)).deep.equals([
      [
        { frame: 1, t: 16, x: 12, y: 89 },
        { frame: 2, t: 32, x: 12, y: 76 }
      ]
    ])
    expect(placesOf(samples, 'notice', 'nowhere')).deep.equals([[]])
  })

  it('finds the first frame with a marker in the window, and flags it', function () {
    const { x, y } = restOf('1B')
    const none = Object.fromEntries(MARKED.map(position => [position, []]))
    const samples = opening({
      changed: {
        ...none,
        // Below the window, then in it.
        P: [undefined, box(20, 900, 1, 0), box(20, 300), box(20, 300)],
        '1B': [undefined, undefined, box(x, y)],
        C: [undefined, undefined, undefined, box(60, 310)]
      }
    })
    expect(firstShown(samples)).deep.equals({
      frame: 2,
      labels: ['Assign P', 'Assign 1B']
    })
    expect(firstShownFlag(samples)).deep.include({
      elements: ['Assign P', 'Assign 1B'],
      frames: [2],
      times: [32]
    })
    expect(firstShown(opening({ changed: none }))).equals(undefined)
    expect(firstShownFlag(opening({ changed: none }))).equals(undefined)
  })

  describe('a run’s proof and its verdict', function () {
    const blocked = new BlockedError('no browser to lease')
    const undrawable = async (): Promise<void> => {
      throw blocked
    }
    const thrownBy = async (run: Promise<void>): Promise<unknown> =>
      await run.then(
        () => undefined,
        (error: unknown) => error
      )

    it('reports a failed check as itself, not as the proof that could not be drawn', async function () {
      const failed = new Error('P was drawn away from its place')
      const judge = (): void => {
        throw failed
      }
      const notes: string[] = []
      const note = (reason: string): void => {
        notes.push(reason)
      }
      expect(await thrownBy(drawThenJudge(undrawable, judge, note))).equals(
        failed
      )
      expect(notes, 'why there is no proof').deep.equals([
        'no browser to lease'
      ])
      expect(await thrownBy(drawThenJudge(async () => {}, judge, note))).equals(
        failed
      )
      expect(notes, 'a proof that was drawn').lengthOf(1)
    })

    it('reports a proof that could not be drawn once every check holds', async function () {
      let judged = 0
      const notes: string[] = []
      const error = await thrownBy(
        drawThenJudge(
          undrawable,
          () => {
            judged++
          },
          reason => {
            notes.push(reason)
          }
        )
      )
      expect(error).equals(blocked)
      expect(judged).equals(1)
      expect(notes).deep.equals(['no browser to lease'])
    })

    it('draws the proof before it judges', async function () {
      const order: string[] = []
      await drawThenJudge(
        async () => {
          await Promise.resolve()
          order.push('drawn')
        },
        () => {
          order.push('judged')
        },
        reason => {
          order.push(reason)
        }
      )
      expect(order).deep.equals(['drawn', 'judged'])
    })
  })
})
