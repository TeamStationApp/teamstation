import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  comesIn,
  easeReach,
  type Emblem,
  emblemArrives,
  type Frame,
  lineLevels,
  motionFile,
  motionOf,
  restRow,
  type RowMove,
  rowMove,
  rowPicture,
  rowShows,
  rowTopPerFrame,
  typedFieldPerFrame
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
/** The page's gap over the row that is part of its picture. */
const GAP = 12
/** A tab bar over the page's foot, where `page` draws one. */
const BAR = { top: 280, bottom: 340 }

/**
 * A page of cards with one row on it at `top`, its foot shaded to `below`: a
 * faint line along its top, and a title far stronger than that line. Slid
 * sideways by `slide` columns, the page's own edge shows at its left. With
 * `bar`, a tab bar stands over the page, its own words as strong.
 */
function page(top: number | null, slide = 0, bar = false): Float64Array {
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
  if (bar) {
    paint(BAR.top, BAR.bottom - BAR.top, 0, width, 250)
    paint(BAR.top + 20, 10, 20, 170, 20)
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

  it('follows a field through what is typed in it', function () {
    // The field's 30 rows have a stripe; typed in, it is a longer, darker one.
    const page = (top: number, typed: boolean): Frame => {
      const data = new Uint8Array(20 * 400).fill(240)
      data.fill(200, top * 20, (top + 30) * 20)
      data.fill(typed ? 0 : 120, (top + 8) * 20, (top + 20) * 20)
      return { width: 20, height: 400, data }
    }
    const film = [
      page(300, false),
      page(200, false),
      page(100, false),
      page(100, true),
      page(210, true),
      page(300, true)
    ]
    expect(typedFieldPerFrame(film, 300, 30)).deep.equals([
      300, 200, 100, 100, 210, 300
    ])
    // A blank strip of the page, much like the empty field, passes over the
    // field at rest with its text: the field is the better likeness.
    const strip = page(300, true)
    strip.data.fill(200, 150 * 20, 180 * 20)
    strip.data.fill(130, 158 * 20, 170 * 20)
    const passing = [...film.slice(0, 5), strip, page(300, true)]
    expect(typedFieldPerFrame(passing, 300, 30)).deep.equals([
      300, 200, 100, 100, 210, 300, 300
    ])
    // Above the highest the field goes, the same strip is not the field.
    const alone = page(150, false)
    const over = [...film.slice(0, 5), alone, page(300, true)]
    expect(typedFieldPerFrame(over, 300, 30)[5]).equals(150)
    expect(typedFieldPerFrame(over, 300, 30, 160)[5]).equals(undefined)
    // The keyboard's space bar, below the field's rest, looks just like the
    // field; the raised field, drawn a little otherwise, is still the one.
    const raised = page(100, false)
    for (let i = 100 * 20; i < 130 * 20; i++) raised.data[i] += 3
    raised.data.set(film[0].data.slice(300 * 20, 330 * 20), 340 * 20)
    const keyed = [...film.slice(0, 2), raised, ...film.slice(3)]
    expect(typedFieldPerFrame(keyed, 300, 30)[2]).equals(100)
  })

  it('reads the way down from the last time the edge is raised', function () {
    // The keyboard goes and comes again over frames, then goes in one.
    const { up, down } = motionOf([
      150, 130, 110, 90, 110, 130, 150, 130, 110, 91, 150, 150
    ])
    expect(up.animated).equals(false)
    expect(down.animated).equals(false)
    expect(down.between).deep.equals([])
  })

  it('reads the way up to the first time the edge is raised', function () {
    // Up in one frame, a row short of where it stands once it comes again.
    const { up, down } = motionOf([
      800, 401, 401, 550, 700, 550, 400, 400, 600, 700, 800
    ])
    expect(up.animated).equals(false)
    expect(up.between).deep.equals([])
    expect(down.between).deep.equals([600, 700])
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
  const STOOD = 200
  const REST = 260
  const picture = rowPicture(page(STOOD), STOOD, ROW, GAP)
  const read = (
    tops: Array<Float64Array | number>
  ): Array<number | undefined> =>
    rowTopPerFrame(
      tops.map(top => (typeof top === 'number' ? page(top) : top)),
      picture,
      STOOD,
      REST
    )
  /** The move the frames show, `ms` from each to the next. */
  const move = (tops: Array<Float64Array | number>, ms: number): RowMove =>
    rowMove(
      read(tops),
      tops.map((_, i) => (i * ms) / 1000),
      STOOD,
      REST
    )

  it('finds a row in every frame by its whole picture, not its strongest edge', function () {
    // Its top line is faint and its title strong, a few lines below.
    const tops = [200, 200, 203, 215, 231, 246, 255, 259, 260, 260]
    expect(read(tops)).deep.equals(tops)
    // The page still sliding in as the row starts.
    expect(read([page(200, 8), page(210, 4), 260])).deep.equals([200, 210, 260])
  })

  it('says where the row is nowhere to be seen', function () {
    expect(read([page(null), 200, 260])).deep.equals([undefined, 200, 260])
    expect(() => rowPicture(page(200), 360, ROW, GAP)).throws(
      'not wholly in the picture'
    )
    expect(() => rowPicture(page(null), 200, ROW, GAP)).throws(
      'nothing to follow'
    )
    // A place whose row would run past the picture's foot is not looked at.
    const low = rowTopPerFrame([page(330)], picture, 320, 350)
    expect(low).deep.equals([330])
  })

  it('never takes what floats over the page for the row', function () {
    const over = [200, 215, 231, 260].map(top => page(top, 0, true))
    // At rest only the gap and the row's first lines stand clear of the bar.
    const tops = rowTopPerFrame(over, picture, STOOD, REST, [BAR])
    expect(tops).deep.equals([200, 215, 231, 260])
    const wide = [{ top: 255, bottom: 340 }]
    expect(rowShows(picture, STOOD, wide)).equals(true)
    expect(rowShows(picture, REST, wide)).equals(false)
    // A strip of it, shaded by what floats beside it, is too little.
    const strip = [{ top: 268, bottom: 400 }]
    expect(rowShows(picture, STOOD, strip)).equals(true)
    expect(rowShows(picture, REST, strip)).equals(false)
    expect(rowTopPerFrame(over, picture, STOOD, REST, wide)).deep.equals([
      200,
      215,
      231,
      undefined
    ])
  })

  it('lets an ease go as far as its time allows, and no farther', function () {
    // 220 ms of a cubic ease out: at 60 frames a second two fifths of the way.
    expect(Math.round(easeReach(216, 1 / 60))).equals(87)
    expect(Math.round(easeReach(216, 0.067))).equals(167)
    // As long as the whole ease: the whole way.
    expect(easeReach(216, 0.22)).equals(218)
    expect(easeReach(216, 5)).equals(218)
  })

  it('calls a row that eases down moved, at either phone’s frame rate', function () {
    const quick = move([200, 200, 203, 215, 226, 238, 249, 255, 260, 260], 17)
    expect(quick.verdict).equals('moved')
    expect(quick.between).deep.equals([255, 249, 238, 226, 215, 203])
    expect(move([200, 206, 226, 248, 260], 67).verdict).equals('moved')
    // Set off while the page that leaves still covers it.
    expect(move([page(null), 206, 220, 234, 248, 260], 17).verdict).equals(
      'moved'
    )
  })

  it('calls a row that jumps so, whole or in part', function () {
    for (const ms of [17, 67, 100]) {
      const whole = move([200, 200, 260, 260], ms)
      expect(whole.verdict, `${ms} ms`).equals('jumped')
      expect(whole.between).deep.equals([])
    }
    expect(move([200, 260], 67).why).equals('from 200 to 260 in 67 ms')
    // Half the way in one frame, then eased.
    expect(move([200, 203, 233, 240, 248, 254, 258, 260], 17).verdict).equals(
      'jumped'
    )
    expect(move([200, 250, 253, 256, 260], 67).verdict).equals('jumped')
    // At its new place from the first frame that shows it.
    expect(move([page(null), 260, 260], 17).verdict).equals('jumped')
    // Down, up, and down again.
    expect(move([200, 215, 231, 220, 231, 246, 260], 67).verdict).equals(
      'jumped'
    )
  })

  it('proves nothing from frames too few, or that lose the row', function () {
    // The whole ease fits between the two.
    expect(move([200, 260], 250).verdict).equals('unproven')
    // One place between, in frames that must show two.
    const few = move([200, 230, 260], 67)
    expect(few.verdict).equals('unproven')
    expect(few.between).deep.equals([230])
    // The recording starts late.
    expect(move([215, 231, 246, 260], 67).verdict).equals('unproven')
    expect(move([page(200), page(null), 240, 250, 260], 17).verdict).equals(
      'unproven'
    )
    expect(() => rowMove([200], [], STOOD, REST)).throws('1 frames read at 0')
  })

  it('asks for no more places between than the film’s frames can show', function () {
    // An Android phone's film, a frame each 67 ms: two or three of the ease.
    const android = [1322, 1332, 1405, 1502, 1541, 1541]
    const at = (ms: number): number[] => android.map((_, i) => (i * ms) / 1000)
    expect(rowMove(android, at(67), 1322, 1541).verdict).equals('moved')
    expect(move([200, 222, 252, 260], 67).verdict).equals('moved')
    // At a frame each 100 ms the ease has time for two, one near its end.
    const sparse = move([200, 230, 260], 100)
    expect(sparse.verdict).equals('moved')
    expect(sparse.between).deep.equals([230])
    expect(move([200, 260, 260], 100).verdict).equals('jumped')
  })

  it('reads past frames that lose the row once it rests', function () {
    // A message over the page fades away, frames after the move.
    const eased = [200, 203, 215, 226, 238, 249, 255, 260, 260]
    const faded = [page(null), page(null), 260, 260]
    expect(move([...eased, ...faded], 17).verdict).equals('moved')
    expect(move([200, 200, 260, 260, ...faded], 17).why).equals(
      'from 200 to 260 in 17 ms'
    )
    // At rest on both sides of the message, and never seen on its way.
    expect(move([page(null), 260, ...faded], 17).verdict).equals('jumped')
  })

  /** An emblem's top and foot in each frame, of 189 at rest. */
  const emblems = (...shows: Array<[number, number]>): Emblem[] =>
    shows.map(([top, foot]) => ({ top, foot }))

  it('finds the frames that have a joining row’s emblem part way', function () {
    const film = emblems([150, 9], [9, 0], [84, 10], [187, 187], [189, 189])
    const { partWay, before } = emblemArrives(film)
    expect(before).equals(1)
    expect(partWay).deep.equals([{ top: 84 / 189, foot: 10 / 189 }])
    // A frame shown twice counts once.
    const twice = emblems([9, 0], [84, 10], [84, 10], [189, 189])
    expect(emblemArrives(twice).partWay).length(1)
    expect(emblemArrives(emblems([189, 189])).before).equals(-1)
    expect(() => emblemArrives([])).throws('no frames')
  })

  it('calls a joining row come in over frames, or whole in one', function () {
    const quick = { minimum: 2, sparse: false }
    const slow = { minimum: 1, sparse: true }
    const seen = emblemArrives(emblems([9, 0], [84, 10], [150, 90], [189, 189]))
    const tops = [200, 224, 250, 260]
    expect(comesIn(seen, tops, STOOD, REST, quick)).equals(true)
    expect(comesIn(seen, tops, STOOD, REST, slow)).equals(true)
    // Between two frames of a sparse film: the place had just begun to open.
    const missed = emblemArrives(emblems([9, 0], [9, 0], [189, 189]))
    expect(comesIn(missed, [200, 215, 250], STOOD, REST, slow)).equals(true)
    expect(comesIn(missed, [200, 215, 250], STOOD, REST, quick)).equals(false)
    // The place stood open, and the row was there in one frame.
    expect(comesIn(missed, [240, 260, 260], STOOD, REST, slow)).equals(false)
    // The row under it not seen before it was there.
    expect(comesIn(missed, [200, undefined, 260], STOOD, REST, slow)).equals(
      false
    )
  })

  it('takes the last frames as at rest where the row cannot be seen there', function () {
    const times = [0, 0.067, 0.134, 0.2, 0.267]
    const tops = [200, 210, 228, 246, undefined]
    const hidden = { restHidden: true }
    expect(rowMove(tops, times, STOOD, REST, hidden).verdict).equals('moved')
    // Not known to be hidden there, it should have been seen.
    expect(rowMove(tops, times, STOOD, REST).verdict).equals('unproven')
    const snap = [200, 200, undefined, undefined, undefined]
    expect(rowMove(snap, times, STOOD, REST, hidden).verdict).equals('jumped')
    // Never seen at all.
    const none = [undefined, undefined]
    expect(rowMove(none, [0, 0.067], STOOD, REST, hidden).verdict).equals(
      'unproven'
    )
  })

  it('keeps a motion’s recording beside the run’s other evidence', function () {
    expect(motionFile('/run', 'open')).equals('/run/open.mp4')
  })
})
