import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  bandOf,
  fieldTopPerFrame,
  type Frame,
  intervalsOf,
  motionFile,
  motionOf,
  restRow,
  timesOf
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

/**
 * A 1500-row frame dark above the field's edge and light from it down, with
 * a bright list row (`rowAt`) above the edge: a stronger change in
 * brightness than the edge's own.
 */
function framedRow(edge: number, rowAt: number, width = 20): Frame {
  const height = 1500
  const data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      data[y * width + x] =
        y >= edge ? 220 : y >= rowAt && y < rowAt + 6 ? 255 : 0
  return { width, height, data }
}

/**
 * A 600-row picture of a grey page: a field 60 rows tall with a rule along
 * its top and bottom (none when `top` is null), a card 100 rows tall with
 * the same rules from `card`, and a black keyboard from `keys` down.
 */
function scene(top: number | null, keys = 600, card?: number): Frame {
  const width = 20
  const height = 600
  const level = new Array<number>(height).fill(245)
  const box = (from: number, tall: number): void => {
    for (let y = from; y < from + tall && y < height; y++)
      level[y] = y < from + 3 || y >= from + tall - 3 ? 230 : 255
  }
  if (card != null) box(card, 100)
  if (top != null) box(top, 60)
  for (let y = keys; y < height; y++) level[y] = 23
  const data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    data.fill(level[y], y * width, (y + 1) * width)
  return { width, height, data }
}

/** Frame times at `fps` a second, from zero. */
const at = (fps: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => i / fps)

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

  it('keeps a motion’s recording beside the run’s other evidence', function () {
    expect(motionFile('/run', 'open')).equals('/run/open.mp4')
  })

  // A keyboard recorded at 12 frames a second: the field's edge jumps 300
  // and 240 rows a frame, past a 30th of a second's reach (125 of 1500).
  // A list row sits just above the edge's raised place, outside its band.
  const edges = [1300, 1300, 1000, 760, 760, 760]
  const twelve = edges.map(e => framedRow(e, 700))
  const band = bandOf(1300, 760, 1500)

  it('bands the search between the raised and rest tops', function () {
    expect(band).deep.equals([722, 1338])
    // Either way round, and kept inside the picture.
    expect(bandOf(760, 1300, 1500)).deep.equals([722, 1338])
    expect(bandOf(5, 1490, 1500)).deep.equals([1, 1499])
    // A small picture still leaves a dozen rows either side.
    expect(bandOf(150, 90, 200)).deep.equals([78, 162])
  })

  it('follows an edge at 12 a second inside its band, past a list row', function () {
    expect(
      fieldTopPerFrame(twelve, 1300, { band, times: at(12, edges.length) })
    ).deep.equals(edges)
  })

  it('reaches further the longer a frame comes after the one before', function () {
    const thirty = fieldTopPerFrame(twelve, 1300, {
      band,
      times: at(30, edges.length)
    })
    // At a 30th of a second's reach the jump to 1000 is out of range.
    expect(thirty[2]).not.equals(1000)
    // A gap twice as long as the rest reaches twice as far.
    const gaps = [0, 1 / 30, 3 / 30, 4 / 30, 5 / 30, 6 / 30]
    expect(
      fieldTopPerFrame(
        [1300, 1300, 1060, 1060, 1060, 1060].map(e => framedRow(e, 700)),
        1300,
        { band, times: gaps }
      )
    ).deep.equals([1300, 1300, 1060, 1060, 1060, 1060])
    // A fixed reach still overrides the frame times.
    expect(
      fieldTopPerFrame(twelve, 1300, {
        times: at(12, edges.length),
        reach: 10
      })[2]
    ).not.equals(1000)
  })

  it('searches unbanded with no raised top, as before, and latches the list row', function () {
    const loose = fieldTopPerFrame(twelve, 1300, {
      times: at(12, edges.length)
    })
    expect(loose.slice(0, 3)).deep.equals([1300, 1300, 1000])
    // From 1000 a 12th of a second's reach takes in the list row at 700.
    expect(loose[3]).within(700, 706)
  })

  it('times each frame by ffprobe, or spreads them over the recording', function () {
    expect(timesOf(3, [0, 0.08, 0.2], 0.3)).deep.equals({
      times: [0, 0.08, 0.2],
      source: 'probe'
    })
    expect(timesOf(4, [0, 0.5], 2)).deep.equals({
      times: [0, 0.5, 1, 1.5],
      source: 'spread'
    })
    expect(timesOf(0, [0.1], 2)).deep.equals({ times: [], source: 'spread' })
  })

  // A field 60 rows tall rising from 500 to 250, a keyboard's black top 20
  // rows under it from the third frame: far the strongest edge in reach.
  const rise = [500, 500, 450, 400, 350, 300, 250, 250]
  const rising = rise.map((top, i) => scene(top, i < 2 ? 600 : top + 80))

  it('follows the field by its own look, never the keyboard’s top', function () {
    const followed = fieldTopPerFrame(rising, 500, {
      band: bandOf(500, 250, 600),
      height: 60
    })
    expect(followed).deep.equals(rise)
    expect(motionOf(followed).up.animated).equals(true)
    // The strongest edge in reach is the keyboard's top.
    expect(fieldTopPerFrame(rising, 500)[2]).equals(530)
  })

  it('keeps the field’s place while it is nowhere, past a card’s like top', function () {
    // A card with the field's own top rule, but taller: its bottom differs.
    const tops = [250, 290, null, 370, 400, 400]
    const followed = fieldTopPerFrame(
      tops.map(top => scene(top, 600, 465)),
      250,
      { reach: 100, height: 60 }
    )
    expect(followed).deep.equals([250, 290, 290, 370, 400, 400])
  })

  it('finds a field that jumped past its reach anywhere in the band', function () {
    const jump = [500, 500, 250, 250, 250, 500, 500]
    const followed = fieldTopPerFrame(
      jump.map((top, i) => scene(top, i >= 3 && i <= 4 ? 330 : 600)),
      500,
      { band: bandOf(500, 250, 600), height: 60 }
    )
    expect(followed).deep.equals(jump)
    const motion = motionOf(followed)
    expect([motion.up.animated, motion.down.animated]).deep.equals([
      false,
      false
    ])
  })

  it('reports the frame intervals’ spread in milliseconds', function () {
    expect(intervalsOf([0, 1 / 30, 0.1, 0.25])).deep.equals({
      min: 33,
      max: 150
    })
    expect(intervalsOf([0])).deep.equals({ min: 0, max: 0 })
  })
})
