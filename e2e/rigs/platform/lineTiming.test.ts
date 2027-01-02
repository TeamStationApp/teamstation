import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { BlockedError, HarnessError } from '../../core/result'
import { toolPath } from '../../core/tools'
import type { GrayFrame, RunTool } from '../../core/video'
import {
  lastPacketSeconds,
  limitChecks,
  type LineRead,
  lineReport,
  lineShare,
  provenLine,
  type RecordedLine,
  recordedLine
} from './lineTiming'
import { type PitchTimes, stallDeadline, type StallVerdict } from './timing'

const flat = (value: number): Uint8Array => new Uint8Array(4).fill(value)

/** A screenshot with `rgb` all over. */
function shot(rgb: [number, number, number]): Buffer {
  const image = new PNG({ width: 50, height: 200 })
  for (let i = 0; i < image.data.length; i += 4)
    image.data.set([...rgb, 255], i)
  return PNG.sync.write(image)
}

const LINE = shot([0xff, 0xd3, 0x4d])
const DARK = shot([16, 24, 20])

/** What `promise` is rejected with. */
async function thrownBy(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error('nothing was thrown')
}

describe('the offline line, recorded', function () {
  describe('lineShare', function () {
    /** A gray frame of 200×1000, lit where `lit` says. */
    const frame = (lit: (x: number, y: number) => boolean): GrayFrame => {
      const width = 200
      const height = 1000
      return {
        width,
        height,
        data: Uint8Array.from({ length: width * height }, (_, i) =>
          lit(i % width, Math.floor(i / width)) ? 209 : 180
        )
      }
    }

    it('is the share of the band as bright as the line', function () {
      expect(lineShare(frame(() => true))).equals(1)
      expect(lineShare(frame(() => false))).equals(0)
      expect(lineShare(frame(x => x < 100))).equals(0.5)
    })

    it('reads nothing outside the band', function () {
      expect(
        lineShare(frame((x, y) => y < 950 || y >= 975 || x < 16 || x >= 184))
      ).equals(0)
    })

    it('is none of a frame too small to have the band', function () {
      expect(
        lineShare({ width: 1, height: 1, data: Uint8Array.from([255]) })
      ).equals(0)
    })
  })

  describe('lastPacketSeconds', function () {
    const probe =
      (stdout: string, status = 0): RunTool =>
      (file, args) => {
        expect(file).equals(toolPath('ffprobe'))
        expect(args.at(-1)).equals('line.mp4')
        return { status, stdout, stderr: 'no such file' }
      }

    it('is the last packet of either track, in whatever order', function () {
      expect(
        lastPacketSeconds('line.mp4', probe('0.0\n19.5\n20.4\n20.1\n'))
      ).equals(20.4)
    })

    it('reads a packet with side data, and passes over one with no time', function () {
      expect(
        lastPacketSeconds('line.mp4', probe('-0.02,\n20.4,\nN/A\n\n'))
      ).equals(20.4)
      expect(lastPacketSeconds('line.mp4', probe('N/A\n'))).equals(undefined)
      expect(lastPacketSeconds('line.mp4', probe(''))).equals(undefined)
    })

    it('throws for a recording ffprobe cannot read', function () {
      expect(() => lastPacketSeconds('line.mp4', probe('', 1))).throws(
        'ffprobe could not read line.mp4: no such file'
      )
    })
  })

  describe('recordedLine', function () {
    const realNow = Date.now
    let clock = 0
    let runDir = ''
    let log: string[] = []

    beforeEach(function () {
      clock = 1_000_000
      log = []
      Date.now = () => clock
      runDir = mkdtempSync(join(tmpdir(), 'line-timing-'))
    })

    afterEach(function () {
      Date.now = realNow
      rmSync(runDir, { recursive: true, force: true })
    })

    const pause = async (ms: number): Promise<void> => {
      log.push(`pause ${ms}`)
      clock += ms
    }

    /** Screenshots that show the line from the `nth` on. */
    const lineFromShot = (nth: number): (() => Buffer) => {
      let taken = 0
      return () => (++taken < nth ? DARK : LINE)
    }

    /** Screenshots of which the `nth` fails. */
    const failingShot = (nth: number): (() => Buffer) => {
      let taken = 0
      return () => {
        if (++taken === nth) throw new Error('no screen')
        return DARK
      }
    }

    /** A phone whose start takes 400 ms to answer, its stop 250, a screenshot 900. */
    const phone = (
      png: () => Buffer = lineFromShot(2),
      artifact: () => Uint8Array = () => Buffer.from('film'),
      fails: { start?: Error; stop?: Error } = {}
    ): Parameters<typeof recordedLine>[0] =>
      ({
        ctx: { runDir },
        screen: { width: 50, height: 200 },
        png: async () => {
          log.push('screenshot')
          clock += 900
          return png()
        },
        m: {
          startRecording: async () => {
            log.push('start')
            clock += 400
            if (fails.start != null) throw fails.start
          },
          stopRecording: async () => {
            log.push('stop')
            clock += 250
            if (fails.stop != null) throw fails.stop
            return { data: 'recordings/line.mp4' }
          },
          artifact: async () => artifact()
        }
      }) as unknown as Parameters<typeof recordedLine>[0]

    /** The stall, answered in 100 ms, and the tap, answered in 300. */
    const act = async (): Promise<PitchTimes> => {
      log.push('act')
      clock += 100
      const stalledAtMs = clock
      const tappedAtMs = clock
      clock += 300
      return { stalledAtMs, tappedAtMs, pitchedAtMs: clock }
    }

    /**
     * The recording of that: begun 200 ms before its start was answered, the
     * tap 3.3 s into it, its end as its stop is asked for.
     */
    const film: LineRead = {
      ptsSeconds: [0, 1, 3.4, 13.5, 13.55],
      lit: [0, 0, 0, 0, 1],
      card: [20, 20, 45, 45, 45].map(flat),
      endSeconds: 20.5
    }
    const card = { x: 10, y: 120, width: 30, height: 10 }

    it('records from before the stall to past the limit, and reads the film', async function () {
      const read = await recordedLine(phone(), 'line', card, act, {
        pause,
        read: async (file, place, screenWidth) => {
          expect(file).equals(join(runDir, 'line.mp4'))
          expect(place).equals(card)
          expect(screenWidth).equals(50)
          return film
        }
      })
      expect(log).deep.equals([
        'start',
        'pause 3000',
        'act',
        'pause 8700',
        'screenshot',
        'pause 6400',
        'screenshot',
        'stop'
      ])
      expect(existsSync(read.file)).equals(true)
      expect(read.at).deep.equals({
        stalledAtMs: 1_003_500,
        tappedAtMs: 1_003_500,
        pitchedAtMs: 1_003_800
      })
      expect(read.frames).equals(5)
      expect(read.endSeconds).equals(20.5)
      expect(read.earlyShot).deep.equals({
        askedAtMs: 1_012_500,
        tookMs: 900,
        lit: 0
      })
      expect(read.endShot).deep.equals({
        askedAtMs: 1_019_800,
        tookMs: 900,
        lit: 1
      })
      expect(read.startTookMs).equals(400)
      expect(read.stopTookMs).equals(250)
      expect(read.verdict.pitchFrame.index).equals(2)
      expect(provenLine(read)).equals(read.verdict)
      expect(read.verdict.absentEarly).equals(true)
      expect(read.verdict.shownInTime).equals(true)
      expect(lineReport(read))
        .includes('absent early: true; shown in time: true\n')
        .and.includes(
          '5 frames, its last picture or sound at 20.5 s; its start took 400 ms'
        )
        .and.includes('its stop 250 ms')
        .and.includes(
          'asked for 9000 ms after the stall, took 900 ms, 0.00 lit'
        )
        .and.includes(
          'asked for 16000 ms after the pitch, took 900 ms, 1.00 lit'
        )
    })

    it('fails a line in no frame and not on the screen at the end', async function () {
      const read = await recordedLine(
        phone(() => DARK),
        'line',
        card,
        act,
        {
          pause,
          read: async () => ({
            ptsSeconds: [0, 1, 3.4, 13.5, 20.4],
            lit: [0, 0, 0, 0, 0],
            card: film.card
          })
        }
      )
      expect(read.endSeconds).equals(undefined)
      expect(read.endShot.lit).equals(0)
      expect(provenLine(read).shownInTime).equals(false)
      expect(lineReport(read)).includes(
        '5 frames, its last picture or sound at unknown s'
      )
    })

    it('is a harness error when the recording cannot be read', async function () {
      // The real reader: FFmpeg reads no recording in the stand-in's bytes.
      const error = await thrownBy(
        recordedLine(phone(), 'line', card, act, { pause })
      )
      expect(error).instanceOf(HarnessError)
      expect(error.message).includes('could not be read')
    })

    it('is a harness error when the recording is lost', async function () {
      const error = await thrownBy(
        recordedLine(
          phone(
            () => LINE,
            () => {
              throw new Error('gone')
            }
          ),
          'line',
          card,
          act,
          { pause, read: async () => film }
        )
      )
      expect(error).instanceOf(HarnessError)
      expect(error.message).includes('was lost: gone')
    })

    for (const [nth, which] of [
      [1, 'early'],
      [2, 'last']
    ] as const)
      it(`is a harness error when the ${which} screenshot fails`, async function () {
        const error = await thrownBy(
          recordedLine(phone(failingShot(nth)), 'line', card, act, {
            pause,
            read: async () => film
          })
        )
        expect(error).instanceOf(HarnessError)
        expect(error.message)
          .includes(`no ${which} screenshot`)
          .and.includes('no screen')
        expect(log.filter(step => step === 'screenshot').length).equals(nth)
        expect(log.at(-1)).equals('stop')
      })

    it('is a harness error when the recording does not start', async function () {
      const error = await thrownBy(
        recordedLine(
          phone(undefined, undefined, { start: new Error('no encoder') }),
          'line',
          card,
          act,
          { pause, read: async () => film }
        )
      )
      expect(error).instanceOf(HarnessError)
      expect(error.message).includes('did not start: no encoder')
      expect(log).deep.equals(['start'])
    })

    it('is blocked when the phone cannot be recorded', async function () {
      const start = new BlockedError('mason-gap:recording')
      expect(
        await thrownBy(
          recordedLine(
            phone(undefined, undefined, { start }),
            'line',
            card,
            act,
            { pause, read: async () => film }
          )
        )
      ).equals(start)
    })

    it('passes on the first error when the stop fails after it', async function () {
      const fails = { stop: new Error('no recording') }
      const options = { pause, read: async () => film }
      const blocked = new BlockedError('mason-gap:network-shaping')
      expect(
        await thrownBy(
          recordedLine(
            phone(undefined, undefined, fails),
            'line',
            card,
            async () => await Promise.reject(blocked),
            options
          )
        )
      ).equals(blocked)
      const shot = await thrownBy(
        recordedLine(
          phone(failingShot(1), undefined, fails),
          'line',
          card,
          act,
          options
        )
      )
      expect(shot).instanceOf(HarnessError)
      expect(shot.message).includes('no early screenshot')
      const lost = await thrownBy(
        recordedLine(
          phone(undefined, undefined, fails),
          'line',
          card,
          act,
          options
        )
      )
      expect(lost).instanceOf(HarnessError)
      expect(lost.message).includes('was lost: no recording')
    })

    it('passes on what the stall or the pitch threw', async function () {
      for (const failure of [
        new BlockedError('mason-gap:network-shaping'),
        new Error('no such point')
      ])
        expect(
          await thrownBy(
            recordedLine(
              phone(),
              'line',
              card,
              async () => await Promise.reject(failure),
              { pause, read: async () => film }
            )
          )
        ).equals(failure)
    })
  })

  describe('provenLine', function () {
    const read = (verdict: Partial<RecordedLine['verdict']>): RecordedLine => ({
      verdict: { pitchFrame: {}, detail: 'the frames', ...verdict },
      at: { stalledAtMs: 0, tappedAtMs: 0, pitchedAtMs: 0 },
      file: 'line.mp4',
      frames: 0,
      earlyShot: { askedAtMs: 0, tookMs: 0, lit: 0 },
      endShot: { askedAtMs: 0, tookMs: 0, lit: 0 },
      startTookMs: 0,
      stopTookMs: 0
    })

    it('answers a pass and each proven failure', function () {
      for (const verdict of [
        { absentEarly: true, shownInTime: true },
        { absentEarly: false, shownInTime: true },
        { absentEarly: true, shownInTime: false },
        { absentEarly: false, unproven: 'the late side' },
        { shownInTime: false, unproven: 'the early side' }
      ])
        expect(provenLine(read(verdict))).includes(verdict)
    })

    it('throws for a limit neither held nor broken', function () {
      for (const verdict of [
        { unproven: 'both sides' },
        { absentEarly: true, unproven: 'the late side' },
        { shownInTime: true, unproven: 'the early side' }
      ]) {
        expect(() => provenLine(read(verdict))).throws(
          HarnessError,
          `${verdict.unproven}: the frames`
        )
        expect(lineReport(read(verdict)))
          .includes(': unproven;')
          .and.includes(`; ${verdict.unproven}\n`)
      }
    })
  })

  describe('limitChecks', function () {
    /**
     * A film's verdict: a frame at each of `frames` seconds after the tap, the
     * pitch drawn in the third, and the line on the screen at the end.
     */
    const verdictOf = (
      frames: Array<[second: number, lit: number]>,
      limits?: Parameters<typeof stallDeadline>[2]
    ): StallVerdict =>
      stallDeadline(
        {
          ptsSeconds: frames.map(([second]) => second + 3),
          lit: frames.map(([, lit]) => lit),
          card: frames.map(([second]) => flat(second < 0.2 ? 20 : 45)),
          startAskedAtMs: 96_800,
          stoppedAtMs: 116_500,
          endSeconds: 19.5,
          endShot: { askedAtMs: 116_300, tookMs: 100, lit: 0.9 },
          earlyShot: { askedAtMs: 109_000, tookMs: 900, lit: 0 }
        },
        { stalledAtMs: 100_000, tappedAtMs: 100_000, pitchedAtMs: 100_300 },
        limits
      )
    const START: Array<[number, number]> = [
      [-3, 0],
      [-1, 0],
      [0.2, 0]
    ]
    const ABSENT =
      "scoring's offline line is absent until 9 s after the stall: "
    const SHOWN = 'it shows by 13 s after the pitch: '

    it('checks both limits of a good run, in order', function () {
      const verdict = verdictOf([...START, [10.3, 0], [10.35, 0.9]])
      expect(limitChecks(verdict)).deep.equals([
        { holds: true, what: `${ABSENT}${verdict.detail}` },
        { holds: true, what: `${SHOWN}${verdict.detail}` }
      ])
    })

    it('checks only the late limit of a late line the recording lost', function () {
      const verdict = verdictOf([...START, [14.2, 0]])
      expect(verdict.absentEarly).equals(undefined)
      expect(limitChecks(verdict)).deep.equals([
        { holds: false, what: `${SHOWN}${verdict.detail}` }
      ])
    })

    it('checks only the late limit of a late line with the early one unproven', function () {
      const verdict = verdictOf([...START, [14.2, 0], [14.25, 0.9]], {
        absentMs: 14_100
      })
      expect(verdict.absentEarly).equals(undefined)
      expect(verdict.firstWith?.index).equals(4)
      expect(limitChecks(verdict)).deep.equals([
        { holds: false, what: `${SHOWN}${verdict.detail}` }
      ])
    })

    it('checks only the early limit of an early line with the late one unproven', function () {
      const verdict = verdictOf([...START, [6.05, 0.9]], { shownMs: 5000 })
      expect(verdict.shownInTime).equals(undefined)
      expect(limitChecks(verdict)).deep.equals([
        { holds: false, what: `${ABSENT}${verdict.detail}` }
      ])
    })
  })
})
