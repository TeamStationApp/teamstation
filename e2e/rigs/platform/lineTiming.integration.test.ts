import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import jpeg from 'jpeg-js'
import { after, before, describe, it } from 'mocha'

import { encode, recordingSeconds, runFfmpeg } from '../../core/video'
import { type LineRead, readLine } from './lineTiming'
import { LINE_BAND } from './offlineScreens'
import { CARD_CHANGED, stallDeadline, type StallVerdict } from './timing'

/** Real FFmpeg: a painted film of the dark scorer, encoded, and read back. */

const WIDTH = 180
const HEIGHT = 400
/** The undo card, in screen points: the frame is twice the screen's size. */
const SCREEN_WIDTH = 90
const CARD = { x: 20, y: 134, width: 50, height: 10 }

/** The scorer with or without the pitch on the undo card, and the line. */
function picture(pitched: boolean, line: boolean): Uint8Array {
  const data = Buffer.alloc(WIDTH * HEIGHT * 4)
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const inBand =
        y >= HEIGHT * LINE_BAND.top - 4 && y < HEIGHT * LINE_BAND.bottom + 4
      const inCard =
        x >= CARD.x * 2 &&
        x < (CARD.x + CARD.width) * 2 &&
        y >= CARD.y * 2 &&
        y < (CARD.y + CARD.height) * 2
      data.set(
        line && inBand
          ? [0xff, 0xd3, 0x4d, 255]
          : pitched && inCard
            ? [60, 90, 75, 255]
            : [16, 24, 20, 255],
        (y * WIDTH + x) * 4
      )
    }
  return jpeg.encode({ data, width: WIDTH, height: HEIGHT }, 95).data
}

/** When the pitch is drawn, in seconds into each film. */
const PITCH_S = 3.2
/** One frame, and the millisecond its time is rounded by. */
const FRAME_S = 1 / 30 + 0.001

describe('the offline line in a real recording', function () {
  this.timeout(60_000)
  let dir = ''

  before(function () {
    dir = mkdtempSync(join(tmpdir(), 'line-film-'))
  })

  after(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  /** A film of 20 s whose line shows `lineS` seconds in. */
  async function film(lineS: number): Promise<LineRead> {
    const file = join(dir, `line-${lineS}.mp4`)
    encode(
      [
        { image: picture(false, false), at: 0 },
        { image: picture(true, false), at: PITCH_S },
        { image: picture(true, true), at: lineS },
        // Past the cut, as the last picture's own length is FFmpeg's to choose.
        { image: picture(true, true), at: 21 }
      ],
      file,
      dir,
      undefined,
      20
    )
    return await readLine(file, CARD, SCREEN_WIDTH)
  }

  /** Its verdict, the tap sent 3 s in and the stop answered at its end. */
  const verdictOf = (read: LineRead): StallVerdict =>
    stallDeadline(
      {
        ...read,
        startAskedAtMs: 999_800,
        stoppedAtMs: 1_020_000,
        endShot: { askedAtMs: 1_019_500, tookMs: 400, lit: 1 },
        earlyShot: { askedAtMs: 1_012_000, tookMs: 900, lit: 0 }
      },
      { stalledAtMs: 1_003_000, tappedAtMs: 1_003_000, pitchedAtMs: 1_003_300 }
    )

  for (const [what, lineS, absentEarly, shownInTime] of [
    ['in time', 13.4, true, true],
    ['early', 9, false, true],
    ['late', 17.5, true, false]
  ] as const)
    it(`finds the pitch and a line that is ${what}`, async function () {
      const read = await film(lineS)
      const verdict = verdictOf(read)
      const at = (index: number | undefined): number =>
        index == null ? NaN : read.ptsSeconds[index]
      expect(read.endSeconds).closeTo(20, 0.1)
      expect(at(verdict.pitchFrame.index)).closeTo(PITCH_S, FRAME_S)
      expect(verdict.pitchFrame.still).lessThan(CARD_CHANGED)
      expect(at(verdict.firstWith?.index)).closeTo(lineS, FRAME_S)
      expect(at(verdict.lastWithout?.index)).closeTo(lineS, 2 * FRAME_S)
      expect(verdict.absentEarly).equals(absentEarly)
      expect(verdict.shownInTime).equals(shownInTime)
      expect(verdict.unproven).equals(undefined)
    })

  /** The film of `lineS` made again with FFmpeg's `args`, and read. */
  async function remade(
    lineS: number,
    args: string[]
  ): Promise<{ file: string; read: LineRead }> {
    await film(lineS)
    const file = join(dir, 'remade.mp4')
    await runFfmpeg([
      ...['-y', '-loglevel', 'error', '-i', join(dir, `line-${lineS}.mp4`)],
      ...args,
      file
    ])
    return { file, read: await readLine(file, CARD, SCREEN_WIDTH) }
  }

  it('does not prove a late line in time by a last picture written too long', async function () {
    // As Mason writes one that follows a second of stillness.
    const { file, read } = await remade(16.5, [
      ...['-bf', '0', '-bsf:v', 'setts=duration=1/TB']
    ])
    expect(recordingSeconds(file)).closeTo(21, 0.1)
    expect(read.endSeconds).equals(read.ptsSeconds.at(-1))
    const verdict = verdictOf(read)
    expect(verdict.firstWith?.pitch.latest).greaterThan(13_000)
    expect(verdict.absentEarly).equals(true)
    expect(verdict.shownInTime).equals(undefined)
  })

  it('counts sound that runs on after the last picture, and not that picture written too long', async function () {
    const { file, read } = await remade(13.4, [
      ...['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '20.4'],
      ...['-bf', '0', '-bsf:v', 'setts=duration=1/TB']
    ])
    expect(recordingSeconds(file)).closeTo(21, 0.1)
    expect(read.ptsSeconds.at(-1)).closeTo(20, 0.1)
    expect(read.endSeconds).closeTo(20.4, 0.1)
  })
})
