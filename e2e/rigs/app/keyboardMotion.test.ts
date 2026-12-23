import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  fieldTopPerFrame,
  type Frame,
  lineLevels,
  motionFile,
  motionOf,
  placesBetween,
  restRow,
  rowTopPerFrame
} from './keyboardMotion'

/** A frame dark above `edge` and light from it down, with a little noise. */
function frame(edge: number, noise = 0, width = 20, height = 200): Frame {
  const data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      data[y * width + x] =
        (y < edge ? 40 : 220) + (noise === 0 ? 0 : (x * 7 + y * 13) % noise)
  return { width, height, data }
}

/** A row's height in `page`, and the lines from its top to its title. */
const ROW = 60
const TITLE = 24

/**
 * A page of cards with one row on it at `top`, its foot shaded to `below`: a
 * faint line along its top, and a title far stronger than that line. Slid
 * sideways by `slide` columns, the page's own edge shows at its left.
 */
function page(top: number | null, slide = 0): Float64Array {
  const width = 200
  const height = 400
  const data = new Uint8Array(width * height).fill(236)
  const paint = (
    y: number,
    lines: number,
    from: number,
    to: number,
    level: number
  ): void => {
    for (let row = y; row < y + lines; row++)
      for (let x = from + slide; x < Math.min(width, to + slide); x++)
        data[row * width + x] = level
  }
  // Another card above, whose own title is as strong.
  paint(20, ROW, 0, width, 255)
  paint(20 + 30, 12, 60, 150, 40)
  if (top != null) {
    paint(top, ROW, 0, width, 255)
    paint(top, 2, 0, width, 214)
    paint(top + TITLE, 10, 20, 170, 20)
    paint(top + TITLE + 18, 6, 20, 90, 140)
  }
  return lineLevels({ width, height, data })
}

describe('keyboard motion in a recording of the screen', function () {
  it('places an element at rest in the recording’s picture, scaled from points', function () {
    // An iPhone: 852 points tall, recorded at 2556 pixels.
    expect(restRow(700, 852, 2556)).equals(2100)
    // Kept inside the picture, so the edge search has a row above it.
    expect(restRow(0, 852, 2556)).equals(1)
    expect(restRow(900, 852, 2556)).equals(2555)
    expect(() => restRow(10, 0, 100)).throws('no height')
  })

  it('follows the edge down the centre column, frame to frame', function () {
    const edges = [150, 150, 140, 120, 100, 90, 90]
    expect(
      fieldTopPerFrame(
        edges.map(e => frame(e)),
        150
      )
    ).deep.equals(edges)
    // Webcam shimmer does not move it.
    expect(
      fieldTopPerFrame(
        edges.map(e => frame(e, 9)),
        150
      )
    ).deep.equals(edges)
  })

  it('keeps up with a fast keyboard on a tall crop', function () {
    // 1500 rows tall: 120 rows a frame, more than a fixed 60 could follow.
    const edges = [1300, 1300, 1180, 1060, 940, 820, 760, 760]
    expect(
      fieldTopPerFrame(
        edges.map(e => frame(e, 0, 20, 1500)),
        1300
      )
    ).deep.equals(edges)
  })

  it('calls a ramp up and back animated, and a jump not', function () {
    const ramp = [150, 150, 140, 125, 110, 95, 90, 90, 100, 115, 130, 145, 150]
    const animated = motionOf(ramp)
    expect(animated.up.animated).equals(true)
    expect(animated.down.animated).equals(true)
    expect(animated.up.between).deep.equals([140, 125, 110, 95])
    const snap = motionOf([150, 150, 90, 90, 90, 150, 150])
    expect(snap.up.animated).equals(false)
    expect(snap.down.animated).equals(false)
    // Up animated, down snapped: each way is judged on its own.
    const half = motionOf([150, 140, 125, 110, 90, 90, 150])
    expect([half.up.animated, half.down.animated]).deep.equals([true, false])
    expect(() => motionOf([])).throws('no frames')
  })

  it('reads each line’s brightness across the screen, but for its sides', function () {
    const { data, ...size } = frame(1, 0, 100, 2)
    // The sides' twentieths do not count.
    data[0] = data[4] = data[99] = 255
    expect([...lineLevels({ ...size, data })]).deep.equals([40, 220])
  })

  // The row stands at 200 and rests a row's height lower, as another joins
  // above it.
  const places = (tops: Array<Float64Array | number>): number[] =>
    placesBetween(
      rowTopPerFrame(
        tops.map(top => (typeof top === 'number' ? page(top) : top)),
        ROW,
        200,
        260
      ),
      200,
      260,
      20
    )

  it('finds a row in every frame by its whole picture, not its strongest edge', function () {
    // Its top line is faint and its title strong, a few lines below.
    const tops = [200, 200, 203, 215, 231, 246, 255, 259, 260, 260]
    const read = tops.map(top => page(top))
    expect(rowTopPerFrame(read, ROW, 200, 260)).deep.equals(tops)
    expect(places(tops)).deep.equals([255, 246, 231, 215, 203])
    // The page still sliding in as the row starts.
    expect(
      rowTopPerFrame([page(200, 8), page(210, 4), page(260)], ROW, 200, 260)
    ).deep.equals([200, 210, 260])
  })

  it('says where the row is nowhere to be seen', function () {
    expect(
      rowTopPerFrame([page(null), page(200), page(260)], ROW, 200, 260)
    ).deep.equals([undefined, 200, 260])
    expect(() => rowTopPerFrame([], ROW, 200, 260)).throws('no frames')
    expect(() => rowTopPerFrame([page(260)], ROW, 200, 360)).throws(
      'not wholly in the picture'
    )
    expect(() => rowTopPerFrame([page(null)], ROW, 200, 260)).throws(
      'nothing to follow'
    )
  })

  it('has no places for a row that jumps, whole or in part', function () {
    expect(places([200, 200, 260, 260])).deep.equals([])
    expect(places([200, 260])).deep.equals([])
    // Half the way in one frame, then eased.
    expect(places([200, 230, 240, 248, 254, 258, 260])).deep.equals([])
  })

  it('has no places for a move not read all the way back', function () {
    // The recording starts late.
    expect(places([215, 231, 246, 260])).deep.equals([])
    // The row is lost on the way.
    expect(places([page(200), page(null), 231, 246, 260])).deep.equals([])
    // It goes down, up, and down again.
    expect(places([200, 215, 231, 220, 231, 246, 260])).deep.equals([])
  })

  it('keeps a motion’s recording beside the run’s other evidence', function () {
    expect(motionFile('/run', 'open')).equals('/run/open.mp4')
  })
})
