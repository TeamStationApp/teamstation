import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { after, before, describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { toolPath } from '../../core/tools'
import type { RunTool } from '../../core/video'
import { readCounter } from './counter'
import { CELLS, DIGIT_TEMPLATES, matchCounter } from './counterDigits'

const FIXTURES = join(__dirname, 'fixtures/counter')
const BOX = { x: 1, y: 2, w: 3, h: 4 }

/** The cut every altered counter starts from: it shows 0005688. */
const SHOWN = 'android-app-0005688.png'

const load = (name: string): PNG =>
  PNG.sync.read(readFileSync(join(FIXTURES, name)))

/** Repaints a picture: `paint` gives a pixel's grey from where it is. */
function repaint(
  picture: PNG,
  paint: (x: number, y: number, grey: number) => number
): PNG {
  const painted = new PNG({ width: picture.width, height: picture.height })
  for (let y = 0; y < picture.height; y++) {
    for (let x = 0; x < picture.width; x++) {
      const at = (y * picture.width + x) * 4
      painted.data.fill(paint(x, y, picture.data[at]), at, at + 3)
      painted.data[at + 3] = 255
    }
  }
  return painted
}

/**
 * Repaints one of the counter's cells, 0 the leading one: `paint` gives the
 * grey from the place in the cell, 0 to 1 across and down.
 */
function repaintCell(
  picture: PNG,
  cell: number,
  paint: (across: number, down: number) => number
): PNG {
  const left = picture.width / 2 + (cell - CELLS.count / 2) * CELLS.width
  return repaint(picture, (x, y, grey) => {
    const across = (x - left) / CELLS.width
    const down = (y - CELLS.top) / (CELLS.bottom - CELLS.top)
    const inside = across >= 0 && across < 1 && down >= 0 && down < 1
    return inside ? paint(across, down) : grey
  })
}

/** Paints a cell as the even mix of the given digits' templates. */
function drawn(...digits: number[]): (across: number, down: number) => number {
  return (across, down) => {
    const row = Math.floor(down * CELLS.rows)
    const column = Math.floor(across * CELLS.columns)
    const ink = digits.map(digit =>
      parseInt(DIGIT_TEMPLATES[digit][row][column], 16)
    )
    const mean = ink.reduce((sum, value) => sum + value, 0) / ink.length
    return Math.round(255 - 17 * mean)
  }
}

const white = (): number => 255

/** How alike two digits' templates are: their correlation. */
function likeness(a: number, b: number): number {
  const [first, second] = [a, b].map(digit => {
    const ink = Array.from(DIGIT_TEMPLATES[digit].join(''), v =>
      parseInt(v, 16)
    )
    const mean = ink.reduce((sum, value) => sum + value, 0) / ink.length
    return ink.map(value => value - mean)
  })
  const dot = (p: number[], q: number[]): number =>
    p.reduce((sum, value, index) => sum + value * q[index], 0)
  return dot(first, second) / Math.sqrt(dot(first, first) * dot(second, second))
}

describe("the frame counter, matched against the pattern's own digits", function () {
  let dir: string

  before(function () {
    dir = mkdtempSync(join(tmpdir(), 'counter-digits-'))
  })

  after(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  /** `readCounter` with FFmpeg stood in for: its cut is `png`. */
  async function read(png: Buffer): Promise<number | null> {
    const scratch = join(dir, 'cut.png')
    const run: RunTool = (file, args) => {
      assert.equal(file, toolPath('ffmpeg'), 'only FFmpeg is run')
      assert.equal(args.at(-1), scratch)
      writeFileSync(scratch, png)
      return { status: 0, stdout: '', stderr: '' }
    }
    return await readCounter('shot.png', BOX, scratch, run)
  }
  const readPicture = async (picture: PNG): Promise<number | null> =>
    await read(PNG.sync.write(picture))

  const numbered = readdirSync(FIXTURES).flatMap(name => {
    const shown = /-(\d{7})\.png$/.exec(name)
    return shown == null ? [] : [{ name, frame: Number(shown[1]) }]
  })

  it('has a counter from every kind of picture', function () {
    assert.equal(numbered.length, 17)
  })

  for (const { name, frame } of numbered) {
    it(`${name} reads ${frame}`, async function () {
      assert.equal(await read(readFileSync(join(FIXTURES, name))), frame)
    })
  }

  it('ios-app-blank.png is unread: nothing is drawn', async function () {
    const blank = readFileSync(join(FIXTURES, 'ios-app-blank.png'))
    assert.equal(await read(blank), null)
  })

  it('other-font.png is unread, not guessed', async function () {
    const other = readFileSync(join(FIXTURES, 'other-font.png'))
    assert.equal(await read(other), null)
  })

  it('leaves a counter with its lower part covered unread', async function () {
    const covered = repaint(load(SHOWN), (_x, y, grey) =>
      y >= 100 ? 255 : grey
    )
    assert.equal(await readPicture(covered), null)
  })

  it('leaves a counter unread with any digit but the first hidden', async function () {
    for (const cell of [1, 2, 3, 4, 5, 6]) {
      const hidden = repaintCell(load(SHOWN), cell, white)
      assert.equal(await readPicture(hidden), null, `cell ${cell}`)
    }
    assert.equal(await readPicture(repaintCell(load(SHOWN), 0, white)), 5688)
  })

  it('leaves a digit between a 3 and an 8 unread, and reads either alone', async function () {
    const last = async (...digits: number[]): Promise<number | null> =>
      await readPicture(repaintCell(load(SHOWN), 6, drawn(...digits)))
    assert.equal(await last(3, 8), null)
    assert.equal(await last(3), 5683)
    assert.equal(await last(8), 5688)
  })

  it('leaves a shape no digit fits unread', async function () {
    const half = repaintCell(load(SHOWN), 4, across => (across < 0.5 ? 0 : 255))
    assert.equal(await readPicture(half), null)
  })

  it('reads a counter 4 px off where the layout puts it', async function () {
    const picture = load(SHOWN)
    const moved = repaint(picture, (x, y) =>
      x < 4 || y < 4 ? 255 : picture.data[((y - 4) * picture.width + x - 4) * 4]
    )
    assert.equal(await readPicture(moved), 5688)
  })

  it('reads a counter drawn 3% larger or smaller than the layout says', async function () {
    const picture = load(SHOWN)
    for (const scale of [0.97, 1.03]) {
      const from = (at: number, size: number): number =>
        Math.round(size / 2 + (at - size / 2) / scale)
      const scaled = repaint(picture, (x, y) => {
        const [column, row] = [from(x, picture.width), from(y, picture.height)]
        const inside =
          column >= 60 &&
          column < picture.width - 60 &&
          row >= 20 &&
          row < picture.height - 20
        return inside ? picture.data[(row * picture.width + column) * 4] : 255
      })
      assert.equal(await readPicture(scaled), 5688, `scale ${scale}`)
    }
  })

  it('reads a counter a translucent bar dims from any row down', async function () {
    const picture = load(SHOWN)
    for (const top of [70, 80, 90, 100, 110, 120, 130]) {
      for (const kept of [0.19, 0.28, 0.5]) {
        const dimmed = repaint(picture, (x, y, grey) =>
          y >= top && y < 180 && x >= 60 && x < picture.width - 60
            ? Math.round(255 - (255 - grey) * kept)
            : grey
        )
        const read = await readPicture(dimmed)
        assert.equal(read, 5688, `${kept} of the ink from row ${top}`)
      }
    }
  })

  it('leaves a cut too small to hold seven digits unread', function () {
    assert.equal(matchCounter(new PNG({ width: 500, height: 200 })), null)
    assert.equal(matchCounter(new PNG({ width: 880, height: 150 })), null)
  })

  it("throws FFmpeg's error when the cut fails", async function () {
    const failed: RunTool = () => ({ status: 1, stdout: '', stderr: 'no crop' })
    await assert.rejects(
      readCounter('shot.png', BOX, join(dir, 'none.png'), failed),
      /no crop/
    )
  })

  it('holds ten digits of 22 rows of 14, none much like another', function () {
    assert.equal(DIGIT_TEMPLATES.length, 10)
    for (const rows of DIGIT_TEMPLATES) {
      assert.equal(rows.length, 22)
      for (const row of rows) assert.match(row, /^[0-9a-f]{14}$/)
    }
    for (let a = 0; a < 10; a++) {
      for (let b = a + 1; b < 10; b++) {
        assert.ok(likeness(a, b) <= 0.75, `${a} and ${b}`)
      }
    }
  })
})
