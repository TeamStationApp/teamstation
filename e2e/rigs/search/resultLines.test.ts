import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  insertRows,
  median,
  missedFrames,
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
