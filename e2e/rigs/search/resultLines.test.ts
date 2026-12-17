import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  boxChange,
  insertRows,
  median,
  missedFrames,
  redrawnAfter,
  repeatedFrames,
  STILL
} from './resultLines'

describe('resultLines', () => {
  it('counts the repeated frames only while the list moves', () => {
    const still = STILL / 2
    // Still before and after; one repeat inside the moving span.
    expect(repeatedFrames([still, still, 3, 2, still, 4, still])).deep.eq({
      frames: 4,
      repeated: 1
    })
    expect(repeatedFrames([still, still])).deep.eq({ frames: 0, repeated: 0 })
    expect(repeatedFrames([])).deep.eq({ frames: 0, repeated: 0 })
  })

  it('counts the frames a recording missed inside its window', () => {
    const p = 1 / 60
    // Frames every period, one gap of three periods, and frames outside.
    const times = [0, 1, 1 + p, 1 + 2 * p, 1 + 5 * p, 1 + 6 * p, 3]
    expect(missedFrames(times, 1, 2)).deep.eq({ frames: 5, missed: 2 })
    expect(missedFrames([], 0, 1)).deep.eq({ frames: 0, missed: 0 })
  })

  it('times a redraw from the action to its first large frame', () => {
    const tint = STILL * 2
    // Frames at 0, 0.1, … 0.6 s. A cursor blink before the tap, the tapped
    // row's tint at 0.2 s, then the list fades in over 0.4 and 0.5 s.
    const times = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6]
    const changes = [30, tint, 0, 20, 18, 0]
    expect(redrawnAfter(times, changes, 0.15)).eq(250)
    // Nothing redrawn after the action, or only noise.
    expect(redrawnAfter(times, [0, 0, 0, 0, 0, 0], 0.15)).eq(undefined)
    expect(redrawnAfter(times, [30, 0, 0, 0, 0, 0], 0.15)).eq(undefined)
    // A redraw in the first frame after the action is not 0 ms unless the
    // action and the frame coincide.
    expect(redrawnAfter(times, [0, 0, 40, 0, 0, 0], 0.15)).eq(150)
  })

  it('measures the mean change inside a box only', () => {
    const width = 4
    const before = new Uint8Array(16)
    const after = new Uint8Array(16)
    // A change at (1, 1) and one outside the box at (3, 3).
    after[1 * width + 1] = 40
    after[3 * width + 3] = 200
    const box = { x: 0, y: 0, width: 2, height: 2 }
    expect(boxChange(before, after, width, box)).eq(10)
    expect(boxChange(before, before, width, box)).eq(0)
    // A box past the frame's bottom stops at it.
    expect(
      boxChange(before, after, width, { x: 0, y: 2, width: 4, height: 9 })
    ).eq(25)
  })

  it('takes the median of odd and even counts', () => {
    expect(median([3, 1, 2])).eq(2)
    expect(median([4, 1, 3, 2])).eq(2.5)
    expect(median([])).eq(0)
  })

  it('inserts rows in one statement, each value a parameter', async () => {
    const calls: Array<[string, unknown[] | undefined]> = []
    const sql = async (
      text: string,
      values?: unknown[]
    ): Promise<{ rows: []; rowCount: number }> => {
      calls.push([text, values])
      return { rows: [], rowCount: 0 }
    }
    await insertRows(sql, 'teams', [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' }
    ])
    await insertRows(sql, 'teams', [])
    expect(calls).deep.eq([
      [
        'insert into teams (id, name) values ($1, $2), ($3, $4)',
        ['a', 'A', 'b', 'B']
      ]
    ])
  })
})
