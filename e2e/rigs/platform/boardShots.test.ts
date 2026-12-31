import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { answeredBy, boardMissed, boardPictured, boardUpBy } from './boardShots'

const answering =
  (stdout: string, status = 0) =>
  () => ({
    status,
    stdout,
    stderr: status === 0 ? '' : 'no such file'
  })

describe('boardShots', function () {
  it('knows the board by its pitch buttons', function () {
    expect(
      boardPictured('a.png', answering('IN PLAY\nBUNT\nCALLED\nSTRIKE'))
    ).equals(true)
    expect(boardPictured('a.png', answering('Exit Current Game'))).equals(false)
    expect(() => boardPictured('a.png', answering('', 1))).throws(
      'tesseract could not read the screen: no such file'
    )
  })

  it('takes the first picture saved as the latest the run answered', function () {
    const dir = mkdtempSync(join(tmpdir(), 'board-shots-'))
    try {
      const saved = [12, 10, 11].map((at, i) => {
        const file = join(dir, `${i}.png`)
        writeFileSync(file, '')
        utimesSync(file, at, at)
        return file
      })
      expect(answeredBy(saved)).equals(10_000)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  const steps = [1000, 2000, 300, 400, 500].map(durationMs => ({ durationMs }))

  const pictures = (
    ...board: boolean[]
  ): Array<{ step: number; board: boolean }> =>
    board.map((shown, i) => ({ step: 2 + i, board: shown }))

  it('takes off the steps after the first picture with the board', function () {
    expect(boardUpBy(5000, 5, steps, pictures(false, true, true))).equals(4500)
    expect(boardUpBy(5000, 5, steps, pictures(true, true, true))).equals(4100)
    expect(boardUpBy(5000, 5, steps, pictures(false, false, true))).equals(5000)
  })

  it('takes off what stands between the pictures too', function () {
    expect(
      boardUpBy(5000, 5, steps, [
        { step: 0, board: false },
        { step: 2, board: true },
        { step: 4, board: true }
      ])
    ).equals(4100)
  })

  it('misses the deadline only by a picture surely past it without the board', function () {
    const before = (step: number): number =>
      steps.slice(1, step).reduce((sum, { durationMs }) => sum + durationMs, 0)
    const shown = (
      ...boards: boolean[]
    ): Array<{ step: number; board: boolean }> =>
      boards.map((board, i) => ({ step: i + 2, board }))
    expect(boardMissed(before(4), steps, shown(false, false, false))).equals(
      true
    )
    expect(
      boardMissed(before(4) + 1, steps, shown(false, false, false))
    ).equals(false)
    // With the board on the last picture, only the one before it counts.
    expect(boardMissed(before(3), steps, shown(false, false, true))).equals(
      true
    )
    expect(boardMissed(before(3) + 1, steps, shown(false, false, true))).equals(
      false
    )
    expect(boardMissed(1, steps, shown(true, false))).equals(false)
    expect(boardMissed(1, undefined, shown(false))).equals(false)
  })

  it('has no time when no picture shows it', function () {
    expect(boardUpBy(5000, 5, steps, pictures(false, false))).equals(undefined)
  })

  it('takes the whole run when its steps were not all timed', function () {
    expect(boardUpBy(5000, 5, undefined, pictures(true, true))).equals(5000)
    expect(boardUpBy(5000, 6, steps, pictures(true, true))).equals(5000)
  })
})
