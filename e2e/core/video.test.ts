import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { runInNewContext } from 'node:vm'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError, HarnessError } from './result'
import { toolPath } from './tools'
import {
  decodeComplaints,
  decodeFirstFrame,
  eachGrayFrame,
  encode,
  filmForReview,
  frames,
  framesText,
  isVideoCheckError,
  lastFramesText,
  makeRunTool,
  MEDIA_COUNTERS_SCRIPT,
  type MediaCounters,
  mediaCountersScript,
  mediaProblems,
  OCR_SCRIPT,
  peakLevel,
  PICTURE_STATE_SCRIPT,
  type PictureState,
  pictureStateScript,
  recordMeasured,
  recordPage,
  recordScreen,
  runFfmpeg,
  type RunTool,
  SCREEN_STREAM_GAP,
  SCREEN_STREAM_STOP_MS,
  scriptString,
  type SpawnToFiles,
  splitFrames,
  streamScreen,
  untilPicture,
  untilPlayed,
  videoCheck,
  VideoCheckError,
  videoSeconds,
  videoSize,
  type WaitClock,
  whileStreaming
} from './video'

/** A stand-in for spawned FFmpeg: what it was asked, and what it prints. */
function fakeSpawn(
  stdout: Uint8Array,
  code = 0,
  stderr = ''
): { run: any; calls: string[][]; stderrs: PassThrough[] } {
  const calls: string[][] = []
  const stderrs: PassThrough[] = []
  const run = ((_command: string, args: string[]) => {
    calls.push(args)
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough
      stderr: PassThrough
    }
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    stderrs.push(child.stderr)
    setImmediate(() => {
      child.stderr.end(stderr)
      child.stdout.end(stdout)
      setImmediate(() => child.emit('close', code))
    })
    return child
  }) as any
  return { run, calls, stderrs }
}

/** A stand-in for `spawnSync`: each call's tool and arguments, and its answer. */
function fakeRun(
  answer: (
    file: string,
    args: string[]
  ) => Partial<{ status: number; stdout: string; stderr: string }>
): { run: RunTool; calls: Array<{ file: string; args: string[] }> } {
  const calls: Array<{ file: string; args: string[] }> = []
  return {
    calls,
    run: (file, args) => {
      calls.push({ file, args })
      return { status: 0, stdout: '', stderr: '', ...answer(file, args) }
    }
  }
}

const DESCRIBED =
  '  Duration: 00:00:12.50, start: 0.000000, bitrate: 10 kb/s\n' +
  '  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1179x2556, 60 fps\n'

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'video-test-'))
}

describe('the video layer', function () {
  it('records the device through maestro-d around the action and keeps the file', async function () {
    const dir = scratch()
    try {
      const steps: string[] = []
      let clock = 0
      const device = {
        startRecording: async (options: { path: string }) => {
          steps.push(`start ${options.path}`)
        },
        stopRecording: async (options: { path: string }) => {
          steps.push(`stop ${options.path}`)
          return { data: 'recordings/motion-2.mp4' }
        },
        artifact: async (file: string) => {
          steps.push(`fetch ${file}`)
          return Buffer.from('movie')
        }
      }
      const kept = await recordScreen(
        device,
        dir,
        'motion',
        async () => {
          steps.push('action')
        },
        () => {
          // Each stamp notes the steps it follows.
          steps.push(`now ${clock}`)
          return (clock += 1000)
        }
      )
      expect(steps).deep.equals([
        'start motion',
        'now 0',
        'action',
        'stop motion',
        'now 1000',
        'fetch recordings/motion-2.mp4'
      ])
      // The start is stamped once the start is answered, the stop once the
      // stop is answered, after the action, and before the file is fetched.
      expect(kept).deep.equals({
        file: join(dir, 'motion.mp4'),
        startedAtMs: 1000,
        stoppedAtMs: 2000
      })
      expect(readFileSync(kept.file, 'utf8')).equals('movie')
      // A failed action is still recorded, kept as evidence, and still fails;
      // a stop that names no file reads the name it was given.
      const fetched: string[] = []
      let failure: unknown
      await recordScreen(
        {
          ...device,
          stopRecording: async () => ({}),
          artifact: async (file: string) => {
            fetched.push(file)
            return Buffer.from('partial')
          }
        },
        join(dir, 'nested'),
        'broken',
        async () => {
          throw new Error('the action failed')
        }
      ).catch((error: unknown) => {
        failure = error
      })
      expect(String(failure)).includes('the action failed')
      expect(fetched).deep.equals(['recordings/broken.mp4'])
      expect(readFileSync(join(dir, 'nested', 'broken.mp4'), 'utf8')).equals(
        'partial'
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports a measured film the device never gave as the harness’s error', async function () {
    const dir = scratch()
    try {
      const device = {
        startRecording: async (): Promise<void> => {},
        stopRecording: async () => ({}),
        artifact: async () => Buffer.from('movie')
      }
      const kept = await recordMeasured(device, dir, 'good', async () => {})
      expect(readFileSync(kept.file, 'utf8')).equals('movie')

      const lostBy = async (
        reason: unknown,
        action = async (): Promise<void> => {}
      ): Promise<unknown> =>
        await recordMeasured(
          {
            ...device,
            stopRecording: async () => {
              throw reason
            }
          },
          dir,
          'lost',
          action
        ).catch((error: unknown) => error)
      const lost = await lostBy(new Error('the recording has no video'))
      expect(lost).instanceOf(HarnessError)
      expect(String(lost)).includes(
        'the recording lost was lost: the recording has no video'
      )
      expect(String(await lostBy('helper-failed'))).includes('helper-failed')

      // A recording that never starts, and an action that fails, stay theirs.
      const refused = await recordMeasured(
        {
          ...device,
          startRecording: async () => {
            throw new Error('CAPTURE_UNAVAILABLE')
          }
        },
        dir,
        'refused',
        async () => {}
      ).catch((error: unknown) => error)
      expect(refused).not.instanceOf(HarnessError)
      const failed = await recordMeasured(device, dir, 'failed', async () => {
        throw new Error('the action failed')
      }).catch((error: unknown) => error)
      expect(failed).not.instanceOf(HarnessError)
      expect(String(failed)).includes('the action failed')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps a scenario’s own outcome when a review film is lost', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'video-review-'))
    try {
      const good = {
        startRecording: async () => undefined,
        stopRecording: async () => ({}),
        artifact: async () => Buffer.from('movie')
      }
      const no = async (): Promise<never> => {
        throw new Error('no video')
      }
      const film = async (
        device: Partial<typeof good>,
        action: () => Promise<void>
      ): Promise<{ lost: string[]; failure?: unknown }> => {
        const lost: string[] = []
        const failure = await filmForReview(
          { ...good, ...device },
          dir,
          'review',
          action,
          reason => lost.push(reason)
        ).then(
          () => undefined,
          (error: unknown) => error
        )
        return { lost, failure }
      }
      let runs = 0
      const act = async (): Promise<void> => {
        runs++
      }
      expect(await film({}, act)).deep.equals({ lost: [], failure: undefined })
      expect(readFileSync(join(dir, 'review.mp4'), 'utf8')).equals('movie')
      // Lost at the start, the stop or the fetch: the action runs once and
      // the reason is told.
      for (const device of [
        { startRecording: no },
        { stopRecording: no },
        { artifact: no }
      ]) {
        runs = 0
        const { lost, failure } = await film(device, act)
        expect(runs).equals(1)
        expect(failure).equals(undefined)
        expect(lost).deep.equals(['the review film review was lost: no video'])
      }
      // The action's own failure stands, whether or not its film is kept.
      const broken = async (): Promise<void> => {
        throw new Error('the action failed')
      }
      for (const device of [{}, { startRecording: no }, { stopRecording: no }])
        expect(String((await film(device, broken)).failure)).includes(
          'the action failed'
        )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads a recording’s picture size and length, and refuses one with neither', function () {
    const { run } = fakeRun(() => ({ status: 1, stderr: DESCRIBED }))
    expect(videoSize('/run/a.mp4', run)).deep.equals({
      width: 1179,
      height: 2556
    })
    expect(videoSeconds('/run/a.mp4', run)).equals(12.5)
    const empty = fakeRun(() => ({ stderr: 'nothing here' })).run
    expect(() => videoSize('/run/b.mp4', empty)).throws('no picture')
    expect(() => videoSeconds('/run/b.mp4', empty)).throws('no duration')
    // By default FFmpeg itself is asked: a file that is not there has no picture.
    expect(() => videoSize(join(tmpdir(), 'no-such-recording.mp4'))).throws()
  })

  it('reads a recording back as cropped grayscale frames', async function () {
    const crop = { width: 4, height: 2, x: 1, y: 2 }
    const raw = new Uint8Array(4 * 2 * 3 + 5).fill(9)
    const { run, calls } = fakeSpawn(raw)
    const read = await frames('/run/motion.mp4', crop, run)
    expect(read).length(3)
    expect(read[0].data).length(8)
    expect(calls[0]).includes('crop=4:2:1:2,crop=4:ih:(iw-4)/2:0,format=gray')
    let error: unknown
    await frames(
      '/run/bad.mp4',
      crop,
      fakeSpawn(new Uint8Array(0), 1).run
    ).catch((caught: unknown) => {
      error = caught
    })
    expect(String(error)).includes('/run/bad.mp4')
    // A crop turned a quarter comes back upright: its sides swapped, and
    // kept as the strip down its middle.
    const turned = fakeSpawn(new Uint8Array(2 * 4 * 2))
    const upright = await frames(
      '/run/motion.mp4',
      { ...crop, turn: 'cw' },
      turned.run
    )
    expect([upright[0].width, upright[0].height]).deep.equals([2, 4])
    expect(turned.calls[0]).includes(
      'crop=4:2:1:2,transpose=1,crop=2:ih:(iw-2)/2:0,format=gray'
    )
    const ccw = fakeSpawn(new Uint8Array(0))
    await frames('/run/motion.mp4', { ...crop, turn: 'ccw' }, ccw.run)
    expect(ccw.calls[0].join(' ')).includes('transpose=2')
    expect(splitFrames(new Uint8Array(7), 2, 2)).length(1)
  })

  it('reads a stretch of a recording’s text with macOS Vision, and leaves no frames', function () {
    const dir = scratch()
    try {
      const { run, calls } = fakeRun((file, args) => {
        if (file === toolPath('ffmpeg') && args.includes('-ss')) {
          const out = args.at(-1)!.replace('f%04d.png', '')
          writeFileSync(join(out, 'f0001.png'), '')
          writeFileSync(join(out, 'f0002.png'), '')
          return {}
        }
        if (file === toolPath('ffmpeg')) return { stderr: DESCRIBED }
        return {
          stdout: [
            'warming up',
            JSON.stringify({ file: args[2], lines: ['Options chosen'] }),
            JSON.stringify({ file: args[1], lines: ['Building schedule'] })
          ].join('\n')
        }
      })
      const read = framesText('/run/a.mp4', dir, -2, 3, 4, run)
      expect(read).deep.equals([
        { atSec: 0.25, lines: ['Options chosen'] },
        { atSec: 0, lines: ['Building schedule'] }
      ])
      expect(calls[0].args.slice(0, 6)).deep.equals([
        '-v',
        'error',
        '-ss',
        '0',
        '-i',
        '/run/a.mp4'
      ])
      expect(calls[1]).deep.include({ file: 'swift' })
      expect(calls[1].args[0]).equals(OCR_SCRIPT)
      expect(existsSync(OCR_SCRIPT)).equals(true)
      expect(readdirSync(dir)).deep.equals([])
      // The last seconds: from the length less those, to the end.
      const last = fakeRun((file, args) =>
        file === toolPath('ffmpeg') && !args.includes('-ss')
          ? { stderr: DESCRIBED }
          : {}
      )
      expect(lastFramesText('/run/a.mp4', dir, 10, 4, last.run)).deep.equals([])
      expect(last.calls[1].args).includes('2.5')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('says why a stretch could not be cut or read', function () {
    const dir = scratch()
    try {
      const cut = fakeRun(() => ({ status: 1, stderr: 'bad input' })).run
      expect(() => framesText('/run/a.mp4', dir, 0, 1, 4, cut)).throws(
        'could not cut'
      )
      const unread = fakeRun((file, args) => {
        if (file === toolPath('ffmpeg')) {
          writeFileSync(
            join(args.at(-1)!.replace('f%04d.png', ''), 'f0001.png'),
            ''
          )
          return {}
        }
        return { status: 1, stderr: 'no Vision' }
      }).run
      expect(() => framesText('/run/a.mp4', dir, 0, 1, 4, unread)).throws(
        'not read'
      )
      expect(readdirSync(dir)).deep.equals([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('encodes painted frames, each shown until the next, and removes them', function () {
    const dir = scratch()
    try {
      let list = ''
      const { run, calls } = fakeRun((_file, args) => {
        list = readFileSync(args[args.indexOf('-i') + 1], 'utf8')
        return {}
      })
      encode(
        [
          { image: Buffer.from('a'), at: 1 },
          { image: Buffer.from('b'), at: 1.25 }
        ],
        '/run/web-build.mp4',
        dir,
        run
      )
      expect(calls[0].args.at(-1)).equals('/run/web-build.mp4')
      expect(calls[0].args).not.includes('-t')
      expect(list).matches(/frame-00000\.jpg'\nduration 0\.250\n/)
      expect(list).matches(/frame-00001\.jpg'\nduration 0\.500\n/)
      expect(list.trim().split('\n').at(-1)).matches(/frame-00001\.jpg'$/)
      expect(readdirSync(dir)).deep.equals([])
      const still = [{ image: Buffer.from('a'), at: 0 }]
      encode(still, '/run/clip.mp4', dir, run, 12)
      expect(calls[1].args.slice(-5).join(' ')).equals(
        '-t 12 -pix_fmt yuv420p /run/clip.mp4'
      )
      expect(() => {
        encode([], '/run/none.mp4', dir, run)
      }).throws('No frames were painted')
      const failing = fakeRun(() => ({ status: 1, stderr: 'no codec' })).run
      expect(() => {
        encode([{ image: Buffer.from('a'), at: 0 }], '/run/x.mp4', dir, failing)
      }).throws('FFmpeg failed: no codec')
      expect(readdirSync(dir)).deep.equals([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the video layer: a page’s recording', function () {
  for (const { named, data } of [
    {
      named: 'the artifact the stop names',
      // As a browser's stop answers: the file, its length and its frames.
      data: {
        path: 'recordings/web-build-2.mp4',
        durationMs: 1200,
        frames: 12
      }
    },
    { named: 'its own name’s when the stop names none', data: undefined }
  ])
    it(`records the page through Mason, and writes ${named}`, async function () {
      const path = join(mkdtempSync(join(tmpdir(), 'record-')), 'web-build.mp4')
      const steps: unknown[] = []
      const m = {
        startRecording: async (step: unknown) => {
          steps.push(['start', step])
        },
        stopRecording: async (step: unknown) => {
          steps.push(['stop', step])
          return { data }
        },
        artifact: async (file: string) => {
          steps.push(['artifact', file])
          return Buffer.from('movie')
        }
      }
      const recording = await recordPage({ m }, path)
      expect(steps).deep.equals([['start', { path: 'web-build' }]])
      await recording.stop()
      expect(steps.slice(1)).deep.equals([
        ['stop', { path: 'web-build' }],
        ['artifact', data?.path ?? 'recordings/web-build.mp4']
      ])
      expect(readFileSync(path, 'utf8')).equals('movie')
    })

  it('says that a recording could not be stopped', async function () {
    const m = {
      startRecording: async () => undefined,
      stopRecording: async () => {
        throw new Error('no recording')
      },
      artifact: async () => Buffer.from('')
    }
    const recording = await recordPage({ m }, '/run/web-build.mp4')
    let failed: unknown
    await recording.stop().catch((error: unknown) => {
      failed = error
    })
    expect(String(failed)).equals('Error: no recording')
  })

  it('notes a recording lost after a failure, and never rejects', async function () {
    const m = {
      startRecording: async () => undefined,
      stopRecording: async () => {
        throw new Error('no recording')
      },
      artifact: async () => Buffer.from('')
    }
    const dir = mkdtempSync(join(tmpdir(), 'record-'))
    const path = join(dir, 'web-build.mp4')
    await (await recordPage({ m }, path)).stopAfterFailure()
    expect(readFileSync(`${path}.log`, 'utf8')).equals(
      'No recording: Error: no recording\n'
    )
    // No directory to write the note in.
    const nowhere = join(dir, 'gone', 'web-build.mp4')
    await (await recordPage({ m }, nowhere)).stopAfterFailure()
    expect(existsSync(`${nowhere}.log`)).equals(false)
  })
})

describe('the video layer: whole frames and their times', function () {
  it('lists the packets’ times in order, and names a failed probe', async function () {
    const { frameTimes } = await import('./video')
    const ok = fakeRun(() => ({ stdout: '0.066\n0\n\n0.033\n' }))
    expect(frameTimes('a.mp4', ok.run)).deep.equals([0, 0.033, 0.066])
    expect(ok.calls[0].file).equals(toolPath('ffprobe'))
    expect(ok.calls[0].args).includes('packet=pts_time')
    const bad = fakeRun(() => ({ status: 1, stderr: 'no such file' }))
    expect(() => frameTimes('b.mp4', bad.run)).throws('no such file')
  })

  it('reads a recording’s length from its container, and none from no number', async function () {
    const { recordingSeconds } = await import('./video')
    const ok = fakeRun(() => ({ stdout: '29.124084\n' }))
    expect(recordingSeconds('a.mp4', ok.run)).equals(29.124084)
    expect(ok.calls[0].file).equals(toolPath('ffprobe'))
    expect(ok.calls[0].args).includes('format=duration')
    const none = fakeRun(() => ({ stdout: 'N/A\n' }))
    expect(recordingSeconds('a.mp4', none.run)).equals(undefined)
    const bad = fakeRun(() => ({ status: 1, stderr: 'no such file' }))
    expect(() => recordingSeconds('b.mp4', bad.run)).throws('no such file')
  })

  it('hands each whole gray frame over once, across chunk edges', async function () {
    const { eachGrayFrame } = await import('./video')
    const raw = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    const { run, calls } = fakeSpawn(raw)
    const seen: number[][] = []
    const count = await eachGrayFrame(
      'c.mp4',
      { width: 2, height: 2 },
      (frame, n) => {
        expect(frame.width).equals(2)
        seen.push([n, ...frame.data])
      },
      run
    )
    expect(count).equals(3)
    expect(seen).deep.equals([
      [0, 1, 2, 3, 4],
      [1, 5, 6, 7, 8],
      [2, 9, 10, 11, 12]
    ])
    expect(calls[0]).includes('gray')
    let failed = ''
    try {
      await eachGrayFrame(
        'd.mp4',
        { width: 1, height: 1 },
        () => undefined,
        fakeSpawn(new Uint8Array(0), 1).run
      )
    } catch (error) {
      failed = String(error)
    }
    expect(failed).contains('exit 1')
  })
})

describe('the video layer: FFmpeg’s log', function () {
  it('reads FFmpeg’s log as it comes, and names its end when FFmpeg fails', async function () {
    const size = { width: 1, height: 1 }
    // Each streamed read takes FFmpeg's stderr: a pipe nobody reads fills,
    // and FFmpeg blocks on its next line (video.integration.test.ts).
    const ok = fakeSpawn(Uint8Array.from([5]), 0, 'a line a frame\n')
    await eachGrayFrame('a.mp4', size, () => undefined, ok.run)
    await frames('a.mp4', { ...size, x: 0, y: 0 }, ok.run)
    await decodeFirstFrame('a.mp4', { pixFmt: 'gray' }, ok.run)
    expect(ok.stderrs.map(stderr => stderr.readableFlowing)).deep.equals([
      true,
      true,
      true
    ])
    let failed = ''
    try {
      await eachGrayFrame(
        'b.mp4',
        size,
        () => undefined,
        fakeSpawn(new Uint8Array(0), 1, 'b.mp4: Invalid data found').run
      )
    } catch (error) {
      failed = String(error)
    }
    expect(failed).contains('exit 1: b.mp4: Invalid data found')
  })
})

describe('the video layer: decodeComplaints', function () {
  it('answers what FFmpeg said, an exit with nothing said, and nothing for a clean decode', async function () {
    const clean = fakeSpawn(new Uint8Array(0))
    expect(await decodeComplaints('https://x.test/a.m3u8', clean.run)).equals(
      ''
    )
    expect(clean.calls[0].join(' ')).equals(
      '-nostdin -hide_banner -v error -i https://x.test/a.m3u8 -f null -'
    )
    const said = 'Invalid NAL unit size'
    expect(
      await decodeComplaints('a', fakeSpawn(new Uint8Array(0), 0, said).run)
    ).equals(said)
    expect(
      await decodeComplaints('a', fakeSpawn(new Uint8Array(0), 1).run)
    ).equals('exit 1')
  })

  it('rejects when FFmpeg cannot be started', async function () {
    const missing = (() => {
      const child = new EventEmitter() as EventEmitter & {
        stderr: PassThrough
      }
      child.stderr = new PassThrough()
      setImmediate(() => child.emit('error', new Error('spawn ENOENT')))
      return child
    }) as any
    const failed = await decodeComplaints('a', missing).catch(String)
    expect(failed).contains('could not start: spawn ENOENT')
  })
})

describe('the video layer: runFfmpeg', function () {
  it('runs the run’s FFmpeg with the arguments, and names its log when it fails', async function () {
    const handed = process.env.TS_E2E_FFMPEG
    process.env.TS_E2E_FFMPEG = '/runner/ffmpeg'
    try {
      const commands: string[] = []
      const ok = fakeSpawn(new Uint8Array(0))
      await runFfmpeg(['-y', 'out.mp4'], ((command: string, args: string[]) => {
        commands.push(command)
        return ok.run(command, args)
      }) as any)
      expect(commands).deep.equals(['/runner/ffmpeg'])
      expect(ok.calls).deep.equals([['-y', 'out.mp4']])
      let failed = ''
      try {
        await runFfmpeg(
          ['-y', 'out.mp4'],
          fakeSpawn(new Uint8Array(0), 1, 'Unknown encoder libx264').run
        )
      } catch (error) {
        failed = String(error)
      }
      expect(failed).contains(
        'FFmpeg (/runner/ffmpeg) failed: exit 1: Unknown encoder libx264'
      )
    } finally {
      if (handed === undefined) delete process.env.TS_E2E_FFMPEG
      else process.env.TS_E2E_FFMPEG = handed
    }
  })

  it('rejects when FFmpeg cannot be started', async function () {
    const missing = (() => {
      const child = new EventEmitter() as EventEmitter & {
        stderr: PassThrough
      }
      child.stderr = new PassThrough()
      setImmediate(() => child.emit('error', new Error('spawn ENOENT')))
      return child
    }) as any
    let failed = ''
    try {
      await runFfmpeg(['-y', 'out.mp4'], missing)
    } catch (error) {
      failed = String(error)
    }
    expect(failed).contains('could not start: spawn ENOENT')
  })
})

describe('the video layer: first frames and HLS fixtures', function () {
  it('decodes one frame, scaled when asked, and answers null when none comes', async function () {
    const { decodeFirstFrame } = await import('./video')
    const ok = fakeSpawn(Uint8Array.from([7, 8, 9]))
    const frame = await decodeFirstFrame(
      'a.mp4',
      { pixFmt: 'rgb24', width: 1, height: 1 },
      ok.run
    )
    expect([...frame!]).deep.equals([7, 8, 9])
    expect(ok.calls[0]).includes('scale=1:1')
    expect(ok.calls[0]).includes('rgb24')
    const plain = fakeSpawn(Uint8Array.from([1]))
    await decodeFirstFrame('b.mp4', { pixFmt: 'gray' }, plain.run)
    expect(plain.calls[0].join(' ')).not.contains('scale=')
    expect(
      await decodeFirstFrame(
        'c.mp4',
        { pixFmt: 'gray' },
        fakeSpawn(Uint8Array.from([1]), 1).run
      )
    ).equals(null)
    expect(
      await decodeFirstFrame(
        'd.mp4',
        { pixFmt: 'gray' },
        fakeSpawn(new Uint8Array(0)).run
      )
    ).equals(null)
    const failing = ((_command: string, _args: string[]) => {
      const child = new EventEmitter() as EventEmitter & { stdout: PassThrough }
      child.stdout = new PassThrough()
      setImmediate(() => child.emit('error', new Error('no ffmpeg')))
      return child
    }) as any
    expect(await decodeFirstFrame('e.mp4', { pixFmt: 'gray' }, failing)).equals(
      null
    )
  })

  it('encodes an event playlist with no end and lists its segments', async function () {
    const { hlsFixture } = await import('./video')
    const dir = scratch()
    try {
      const { run, calls } = fakeRun((_file, args) => {
        writeFileSync(join(dir, 'master1.ts'), '')
        writeFileSync(join(dir, 'master0.ts'), '')
        writeFileSync(args[args.length - 1], '#EXTM3U\n')
        return {}
      })
      const names = hlsFixture(
        dir,
        { seconds: 12, size: '320x180', fps: 10, gop: 20, segmentSeconds: 4 },
        run
      )
      expect(names).deep.equals(['master.m3u8', 'master0.ts', 'master1.ts'])
      const args = calls[0].args.join(' ')
      expect(args).contains('testsrc2=size=320x180:rate=10')
      expect(args).contains('-hls_flags omit_endlist')
      expect(args).contains('-g 20')
      expect(() =>
        hlsFixture(
          dir,
          { seconds: 1, size: '2x2', fps: 1, gop: 1, segmentSeconds: 1 },
          fakeRun(() => ({ status: 1, stderr: 'bad' })).run
        )
      ).throws('bad')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the video layer: pictures compared and read', function () {
  it('compares each picture with the one before it inside a box', async function () {
    const { lumaDiffs } = await import('./video')
    const ok = fakeRun(() => ({
      stdout:
        'frame:0\nlavfi.signalstats.YAVG=0.000\nframe:1\nlavfi.signalstats.YAVG=3.5\nlavfi.signalstats.YAVG=0.25\n'
    }))
    expect(
      lumaDiffs({ pattern: 'd/%06d.png' }, { x: 1.4, y: 2, w: 9, h: 7 }, ok.run)
    ).deep.equals([0, 3.5, 0.25])
    expect(ok.calls[0].args).includes('-framerate')
    expect(ok.calls[0].args.join(' ')).contains('crop=8:6:1:2')
    lumaDiffs({ video: 'v.mp4' }, { x: 0, y: 0, w: 1, h: 1 }, ok.run)
    expect(ok.calls[1].args).not.includes('-framerate')
    expect(ok.calls[1].args.join(' ')).contains('crop=2:2:0:0')
    const bad = fakeRun(() => ({ status: 1, stderr: 'no input' }))
    expect(() =>
      lumaDiffs({ video: 'v.mp4' }, { x: 0, y: 0, w: 4, h: 4 }, bad.run)
    ).throws('no input')
  })

  it('cuts a box out for its digits or its white text, and names a failed cut', async function () {
    const { cutBox } = await import('./video')
    const box = { x: 10, y: 20, w: 30, h: 40 }
    const ok = fakeRun(() => ({}))
    cutBox('a.png', box, 's.png', 'digits', ok.run)
    cutBox('a.png', box, 's.png', 'white', ok.run)
    expect(ok.calls.map(call => call.file)).deep.equals([
      toolPath('ffmpeg'),
      toolPath('ffmpeg')
    ])
    const [digits, white] = ok.calls.map(call => call.args.join(' '))
    expect(digits).contains('crop=30:40:10:20')
    expect(digits).contains('negate')
    expect(white).contains('crop=30:40:10:20')
    expect(white).contains('gt(val,235)')
    expect(white).not.contains('negate')
    const cut = fakeRun(() => ({ status: 1, stderr: 'bad crop' }))
    expect(() => {
      cutBox('a.png', box, 's.png', 'digits', cut.run)
    }).throws('bad crop')
  })

  it('reads white text out of a box, and names a failed tool', async function () {
    const { ocrBox } = await import('./video')
    const box = { x: 10, y: 20, w: 30, h: 40 }
    const ok = fakeRun(file => ({
      stdout: file === toolPath('tesseract') ? ' Home\n' : ''
    }))
    expect(ocrBox('a.png', box, 's.png', ok.run)).equals('Home')
    expect(ok.calls).has.length(2)
    expect(ok.calls[0].args.join(' ')).contains('gt(val,235)')
    expect(ok.calls[1].file).equals(toolPath('tesseract'))
    expect(ok.calls[1].args).deep.equals(['s.png', 'stdout', '--psm', '7'])
    const cut = fakeRun(() => ({ status: 1, stderr: 'bad crop' }))
    expect(() => ocrBox('a.png', box, 's.png', cut.run)).throws('bad crop')
    const unread = fakeRun(file =>
      file === toolPath('tesseract') ? { status: 1, stderr: 'no tessdata' } : {}
    )
    expect(() => ocrBox('a.png', box, 's.png', unread.run)).throws(
      'no tessdata'
    )
  })

  it('reads the digits of a cut and nothing else, and names a failed tool', async function () {
    const { ocrDigits } = await import('./video')
    const ok = fakeRun(() => ({ stdout: '0003112\n' }))
    expect(ocrDigits('s.png', ok.run)).equals('0003112')
    expect(ok.calls).has.length(1)
    expect(ok.calls[0].file).equals(toolPath('tesseract'))
    expect(ok.calls[0].args).deep.equals([
      ...['s.png', 'stdout', '--psm', '7'],
      ...['-c', 'tessedit_char_whitelist=0123456789']
    ])
    const bad = fakeRun(() => ({ status: 1, stderr: 'no tessdata' }))
    expect(() => ocrDigits('s.png', bad.run)).throws('no tessdata')
  })

  it('cuts a recording into timed numbered pictures', async function () {
    const { stillFrames } = await import('./video')
    const dir = join(scratch(), 'stills')
    const ok = fakeRun((_file, args) => {
      const out = args.at(-1)!
      for (const n of [2, 1, 3])
        writeFileSync(out.replace('%06d', String(n).padStart(6, '0')), 'x')
      writeFileSync(join(dir, 'notes.txt'), 'x')
      return {}
    })
    const stills = stillFrames('r.mp4', dir, 4, ok.run)
    expect(stills.map(one => one.atSec)).deep.equals([0, 0.25, 0.5])
    expect(stills[0].file).equals(join(dir, '000001.png'))
    expect(ok.calls[0].args).includes('fps=4')
    const bad = fakeRun(() => ({ status: 1, stderr: 'broken' }))
    expect(() => stillFrames('r.mp4', dir, 4, bad.run)).throws('broken')
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('the video layer: a recording’s sound', function () {
  it('says whether a recording has a sound track', async function () {
    const { hasAudio } = await import('./video')
    const loud = fakeRun(() => ({
      stderr: `${DESCRIBED}  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz\n`
    }))
    expect(hasAudio('a.mp4', loud.run)).equals(true)
    expect(loud.calls[0].args).deep.equals(['-hide_banner', '-i', 'a.mp4'])
    expect(
      hasAudio('b.mp4', fakeRun(() => ({ stderr: DESCRIBED })).run)
    ).equals(false)
  })

  it('reads each second’s first momentary loudness and the summary', async function () {
    const { momentaryLoudness } = await import('./video')
    const stderr = [
      '[Parsed_ebur128_0] t: 0.1      TARGET:-23 LUFS    M: -inf S:-120.7',
      '[Parsed_ebur128_0] t: 0.5      TARGET:-23 LUFS    M: -40.2 S:-120.7',
      '[Parsed_ebur128_0] t: 1.2      TARGET:-23 LUFS    M: -31.5 S: -35.0',
      '[Parsed_ebur128_0] Summary:',
      '  Integrated loudness:',
      '    I:         -30.1 LUFS'
    ].join('\n')
    const { run, calls } = fakeRun(() => ({ stderr }))
    const measured = momentaryLoudness('c.mp4', run)
    expect([...measured.seconds]).deep.equals([
      [0, '-inf'],
      [1, '-31.5']
    ])
    expect(measured.summary).matches(/^Summary:[\s\S]*-30\.1 LUFS$/)
    expect(calls[0].args).includes('ebur128')
    const none = momentaryLoudness('d.mp4', fakeRun(() => ({})).run)
    expect(none.seconds.size).equals(0)
    expect(none.summary).equals('')
    const bad = fakeRun(() => ({ status: 1, stderr: 'no audio' })).run
    expect(() => momentaryLoudness('e.mp4', bad)).throws('no audio')
  })

  it('cuts a sound to its first seconds, or keeps the whole of it', async function () {
    const { clipAudio } = await import('./video')
    const { run, calls } = fakeRun(() => ({}))
    clipAudio('whole.mp3', 'cut.mp3', 1.234, run)
    clipAudio('whole.mp3', 'all.mp3', null, run)
    expect(calls[0].args).includes('-t')
    expect(calls[0].args[calls[0].args.indexOf('-t') + 1]).equals('1.23')
    expect(calls[0].args.at(-1)).equals('cut.mp3')
    expect(calls[1].args).not.includes('-t')
    const bad = fakeRun(() => ({ status: 1, stderr: 'no codec' })).run
    expect(() => {
      clipAudio('whole.mp3', 'x.mp3', null, bad)
    }).throws('FFmpeg cut nothing: no codec')
  })

  it('joins sounds through a list it removes, whatever FFmpeg does', async function () {
    const { joinAudio } = await import('./video')
    const dir = scratch()
    try {
      let list = ''
      const { run, calls } = fakeRun((_file, args) => {
        list = readFileSync(args[args.indexOf('-i') + 1], 'utf8')
        return {}
      })
      joinAudio(['/a/1.mp3', '/a/2.mp3'], '/a/all.mp3', dir, run)
      expect(list).equals("file '/a/1.mp3'\nfile '/a/2.mp3'")
      expect(calls[0].args.at(-1)).equals('/a/all.mp3')
      expect(readdirSync(dir)).deep.equals([])
      expect(() => {
        joinAudio([], '/a/none.mp3', dir, run)
      }).throws('No sound to join')
      const bad = fakeRun(() => ({ status: 1, stderr: 'bad list' })).run
      expect(() => {
        joinAudio(['/a/1.mp3'], '/a/x.mp3', dir, bad)
      }).throws('FFmpeg joined nothing: bad list')
      expect(readdirSync(dir)).deep.equals([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

/** A stand-in for a spawned `mason stream`: it runs until killed, or ends by itself. */
function fakeStream(behaviour: { ignore?: string[] } = {}): {
  spawnTool: any
  calls: Array<{ bin: string; args: string[]; env: unknown }>
  kills: string[]
  end: (code: number | null, signal?: string, said?: string) => void
  fail: (error: Error) => void
} {
  const calls: Array<{ bin: string; args: string[]; env: unknown }> = []
  const kills: string[] = []
  let child: any
  const fail = (error: Error): void => {
    setImmediate(() => child.emit('error', error))
  }
  const end = (code: number | null, signal?: string, said = ''): void => {
    if (said !== '') child.stderr.write(said)
    setImmediate(() => child.emit('close', code, signal ?? null))
  }
  const spawnTool = ((bin: string, args: string[], options: any) => {
    calls.push({ bin, args, env: options.env })
    child = new EventEmitter()
    child.stderr = new PassThrough()
    child.kill = (signal: string) => {
      kills.push(signal)
      // A stream that ignores the signal goes on as if it never came.
      if (!(behaviour.ignore ?? []).includes(signal)) end(null, signal)
      return true
    }
    return child
  }) as any
  return { spawnTool, calls, kills, end, fail }
}

describe('the video layer: a screen streamed through Mason', function () {
  it("keeps a failed trial's own error over the stream's Blocked stop, and throws the stop's only when the trial passed", async function () {
    const blocked = new BlockedError(
      `${SCREEN_STREAM_GAP}: Mason's stream of d@h at 60 fps ended early (exit 2)`
    )
    const said: string[] = []
    let stops = 0
    const ending = {
      stop: async () => {
        stops++
        throw blocked
      }
    }
    // The cameras did not advance, and the stream also ended in the abort.
    const failure = new assert.AssertionError({
      message: 'both visible cameras must be advancing'
    })
    const thrown = await whileStreaming(
      ending,
      async () => {
        throw failure
      },
      line => said.push(line)
    ).then(
      () => undefined,
      (caught: unknown) => caught
    )
    expect(thrown).equals(failure)
    expect(stops).equals(1)
    expect(said).deep.equals([
      `the screen stream also failed to stop, after the body failed: ${blocked.message}`
    ])

    // A gesture that failed with a stream that stopped cleanly: its error.
    const gesture = new Error('holdThenTap: the hold was not delivered')
    let clean = 0
    const stopping = {
      stop: async () => {
        clean++
      }
    }
    const lost = await whileStreaming(stopping, async () => {
      throw gesture
    }).then(
      () => undefined,
      (caught: unknown) => caught
    )
    expect(lost).equals(gesture)
    expect(clean).equals(1)

    // A trial that passed: the stream's Blocked stop is the error.
    const passed = await whileStreaming(
      ending,
      async () => 'measured',
      line => said.push(line)
    ).then(
      () => undefined,
      (caught: unknown) => caught
    )
    expect(passed).equals(blocked)
    expect(said).length(1)

    // And with both clean, the body's value.
    expect(await whileStreaming(stopping, async () => 7)).equals(7)
    expect(clean).equals(2)
  })

  const options = (spawnTool: any): Parameters<typeof streamScreen>[2] => ({
    fps: 60,
    spawnTool,
    bin: () => '/run/bin/mason',
    env: () => ({ HOME: '/run/mason-home' })
  })

  it("streams the leased device at the rate asked, with the run's Mason client, until stopped", async function () {
    const fake = fakeStream()
    const stream = streamScreen(
      'iphone-1@bench',
      '/run/a.mp4',
      options(fake.spawnTool)
    )
    expect(fake.calls).deep.equals([
      {
        bin: '/run/bin/mason',
        args: [
          'stream',
          '--device',
          'iphone-1@bench',
          '--fps',
          '60',
          '-o',
          '/run/a.mp4'
        ],
        env: { HOME: '/run/mason-home' }
      }
    ])
    stream.alive()
    await stream.stop()
    expect(fake.kills).deep.equals(['SIGINT'])
    // Stopping again after it ended neither kills nor fails.
    await stream.stop()
    expect(fake.kills).deep.equals(['SIGINT'])
  })

  it('blocks a stream that ends early or fails, naming the gap and what Mason said', async function () {
    const early = fakeStream()
    const stream = streamScreen('d@h', '/run/b.mp4', options(early.spawnTool))
    early.end(2, undefined, 'fps 60 is not supported')
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    let error: Error | undefined
    try {
      stream.alive()
    } catch (caught) {
      error = caught as Error
    }
    expect(error).instanceOf(BlockedError)
    expect(error!.message).equals(
      `${SCREEN_STREAM_GAP}: Mason's stream of d@h at 60 fps ended early (exit 2): fps 60 is not supported`
    )
    const stopped = await stream.stop().then(
      () => undefined,
      (caught: unknown) => caught as Error
    )
    expect(stopped).instanceOf(BlockedError)
    expect(stopped!.message).contains('ended early (exit 2)')
    expect(early.kills).deep.equals([])

    // One that ends by itself before it is stopped, even cleanly, ended early:
    // its file is cut short.
    for (const code of [0, 130]) {
      const clean = fakeStream()
      const done = streamScreen('d@h', '/run/c.mp4', options(clean.spawnTool))
      clean.end(code)
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
      const cut = await done.stop().then(
        () => undefined,
        (caught: unknown) => caught as Error
      )
      expect(cut).instanceOf(BlockedError)
      expect(cut!.message).equals(
        `${SCREEN_STREAM_GAP}: Mason's stream of d@h at 60 fps ended early (exit ${code})`
      )
      expect(clean.kills).deep.equals([])
    }

    // One that fails as it stops.
    const failing = fakeStream({ ignore: ['SIGINT'] })
    const failed = streamScreen('d@h', '/run/f.mp4', options(failing.spawnTool))
    const stopping = failed.stop()
    failing.end(3, undefined, 'lost the device')
    const error3 = await stopping.then(
      () => undefined,
      (caught: unknown) => caught as Error
    )
    expect(error3!.message).equals(
      `${SCREEN_STREAM_GAP}: Mason's stream of d@h at 60 fps failed (exit 3): lost the device`
    )
  })

  it('blocks a stream that could not run, never throwing its error at the process', async function () {
    const broken = fakeStream()
    const stream = streamScreen('d@h', '/run/e.mp4', options(broken.spawnTool))
    broken.fail(new Error('spawn /run/bin/mason EACCES'))
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    expect(() => {
      stream.alive()
    }).throws(
      `${SCREEN_STREAM_GAP}: Mason's stream of d@h at 60 fps ended early (could not run: spawn /run/bin/mason EACCES)`
    )
    const stopped = await stream.stop().then(
      () => undefined,
      (caught: unknown) => caught as Error
    )
    expect(stopped).instanceOf(BlockedError)
    expect(stopped!.message).contains(
      'ended early (could not run: spawn /run/bin/mason EACCES)'
    )
    expect(broken.kills).deep.equals([])

    // An error while it is being stopped (the signal could not be sent) fails it.
    const unsignalled = fakeStream({ ignore: ['SIGINT'] })
    const held = streamScreen(
      'd@h',
      '/run/g.mp4',
      options(unsignalled.spawnTool)
    )
    const stopping = held.stop()
    unsignalled.fail(new Error('kill EPERM'))
    const refused = await stopping.then(
      () => undefined,
      (caught: unknown) => caught as Error
    )
    expect(refused!.message).equals(
      `${SCREEN_STREAM_GAP}: Mason's stream of d@h at 60 fps failed (kill EPERM)`
    )
  })

  it('kills a stream that will not finish its file once stopped, and blocks it', async function () {
    const stuck = fakeStream({ ignore: ['SIGINT'] })
    const stream = streamScreen('d@h', '/run/s.mp4', {
      ...options(stuck.spawnTool),
      stopMs: 5
    })
    const stopped = await stream.stop().then(
      () => undefined,
      (caught: unknown) => caught as Error
    )
    expect(stuck.kills).deep.equals(['SIGINT', 'SIGKILL'])
    expect(stopped).instanceOf(BlockedError)
    expect(stopped!.message).equals(
      `${SCREEN_STREAM_GAP}: Mason's stream of d@h at 60 fps did not finish its file within 5 ms of being stopped, and was killed`
    )
    expect(SCREEN_STREAM_STOP_MS).equals(60_000)
  })
})

describe('the media checks', function () {
  const playing = (
    frames: number,
    audioBytes: number,
    currentTime = 0,
    paused = false
  ): MediaCounters => ({
    frames,
    audioBytes,
    currentTime,
    paused,
    muted: false
  })

  /** A clock that moves only when the wait sleeps. */
  const fakeClock = (): WaitClock & { t: number } => {
    const clock = {
      t: 0,
      now: () => clock.t,
      sleep: async (ms: number) => {
        clock.t += ms
      }
    }
    return clock
  }
  const rejection = async (wait: Promise<unknown>): Promise<Error> => {
    try {
      await wait
    } catch (error) {
      return error as Error
    }
    throw new Error('it resolved')
  }

  it('reads frames and decoded audio between two readings of a playing element', function () {
    expect(
      mediaProblems(playing(10, 100), playing(40, 900), { expectAudio: true })
    ).deep.equals([])
    expect(
      mediaProblems(playing(10, 100), playing(10, 900), { expectAudio: true })
    ).deep.equals(['frozen'])
    expect(
      mediaProblems(playing(10, 100), playing(40, 100), { expectAudio: true })
    ).deep.equals(['no audio decoded'])
    expect(mediaProblems(playing(10, 100), playing(40, 100))).deep.equals([])
    expect(
      mediaProblems(playing(10, 100), playing(10, 100, 0, true), {
        expectAudio: true
      })
    ).deep.equals([])
  })

  it('does not judge a counter that went down, a reload of the element, between two readings', function () {
    // A recovery reloads the element: about 450 frames against 1200 before,
    // or none yet when the reading falls just after the reload.
    for (const after of [playing(450, 2000), playing(0, 0)])
      expect(
        mediaProblems(playing(1200, 5000), after, { expectAudio: true })
      ).deep.equals([])
    expect(
      mediaProblems(playing(1200, 5000), playing(1200, 5000), {
        expectAudio: true
      })
    ).deep.equals(['frozen', 'no audio decoded'])
  })

  it('throws a VideoCheckError naming the problems, and nothing with none', function () {
    expect(() => {
      videoCheck([], 'page A')
    }).not.to.throw()
    let thrown: unknown
    try {
      videoCheck(['frozen', 'no audio decoded'], 'page A')
    } catch (error) {
      thrown = error
    }
    expect(thrown).instanceOf(VideoCheckError)
    expect((thrown as Error).name).equals('VideoCheckError')
    expect((thrown as Error).message).equals('page A: frozen, no audio decoded')
    const copy = new Error('from another copy')
    copy.name = 'VideoCheckError'
    expect(isVideoCheckError(copy)).equals(true)
    expect(isVideoCheckError(new Error('x'))).equals(false)
    expect(isVideoCheckError('VideoCheckError')).equals(false)
  })

  it('page scripts read the element and answer null without one', function () {
    for (const script of [MEDIA_COUNTERS_SCRIPT, PICTURE_STATE_SCRIPT]) {
      const run = (video: unknown): unknown =>
        runInNewContext(script, {
          document: { querySelector: () => video },
          performance: { getEntriesByType: () => [] },
          URL
        })
      expect(run(null)).equals(null)
    }
    const element = {
      getVideoPlaybackQuality: () => ({ totalVideoFrames: 12 }),
      webkitAudioDecodedByteCount: 300,
      currentTime: 2.5,
      paused: false,
      muted: true,
      readyState: 4,
      videoWidth: 320,
      networkState: 2,
      buffered: {
        length: 2,
        start: (i: number) => [0, 4][i],
        end: (i: number) => [2, 5][i]
      }
    }
    const read = (script: string): unknown =>
      runInNewContext(script, {
        document: { querySelector: () => element },
        // The page's resources: the master, a refused media playlist, then one answered.
        performance: {
          getEntriesByType: () => [
            {
              name: 'https://s/api/v1/videos/v/hls/master.m3u8?t=x',
              responseStatus: 200
            },
            {
              name: 'https://s/api/v1/videos/v/hls/index.m3u8?t=x',
              responseStatus: 403
            },
            {
              name: 'https://s/api/v1/videos/w/hls/video.m3u8?t=x',
              responseStatus: 200
            }
          ]
        },
        URL
      })
    expect(read(MEDIA_COUNTERS_SCRIPT)).deep.equals({
      frames: 12,
      audioBytes: 300,
      currentTime: 2.5,
      paused: false,
      muted: true
    })
    expect(read(PICTURE_STATE_SCRIPT)).deep.equals({
      readyState: 4,
      videoWidth: 320,
      networkState: 2,
      buffered: 3,
      playlist: true
    })
    // Only the master answered, and the media playlist was refused: no playlist.
    const refused = runInNewContext(PICTURE_STATE_SCRIPT, {
      document: { querySelector: () => element },
      performance: {
        getEntriesByType: () => [
          {
            name: 'https://s/api/v1/videos/v/hls/master.m3u8',
            responseStatus: 200
          },
          {
            name: 'https://s/api/v1/videos/v/hls/index.m3u8',
            responseStatus: 403
          }
        ]
      },
      URL
    }) as PictureState
    expect(refused.playlist).equals(false)
  })

  it('page scripts read the element a selector names, the first <video> by default', function () {
    const sample = 'video[aria-label="Sample game video"]'
    for (const script of [mediaCountersScript, pictureStateScript]) {
      const asked: string[] = []
      const run = (selector?: string): void => {
        runInNewContext(script(selector), {
          document: {
            querySelector: (wanted: string) => {
              asked.push(wanted)
              return null
            }
          }
        })
      }
      run()
      run(sample)
      expect(asked).deep.equals(['video', sample])
    }
    expect(MEDIA_COUNTERS_SCRIPT).equals(mediaCountersScript())
    expect(PICTURE_STATE_SCRIPT).equals(pictureStateScript())
  })

  describe('untilPicture', function () {
    const state = (
      readyState: number,
      networkState = 2,
      videoWidth = 320,
      buffered = 0
    ): PictureState => ({
      readyState,
      videoWidth,
      networkState,
      buffered
    })

    it('resolves once a frame is ready', async function () {
      const clock = fakeClock()
      const readings = [null, state(1), state(1, 2, 0), state(2)]
      const got = await untilPicture(
        'page A',
        async () => readings.shift() ?? null,
        10_000,
        clock
      )
      expect(got).deep.equals(state(2))
      expect(clock.t).equals(1500)
    })

    it('throws a VideoCheckError with the last readings for an element held at HAVE_METADATA with a source', async function () {
      const error = await rejection(
        untilPicture('page A', async () => state(1), 3000, fakeClock())
      )
      expect(error).instanceOf(VideoCheckError)
      expect(error.message).contains('page A: picture never started in 3000ms')
      expect(error.message).contains('"readyState":1')
    })

    it('throws an ordinary Error with no element, or one that never had a source', async function () {
      const none = await rejection(
        untilPicture('page A', async () => null, 1000, fakeClock())
      )
      expect(isVideoCheckError(none)).equals(false)
      expect(none.message).equals(
        'page A: no picture in 1000ms: no video element'
      )
      const empty = await rejection(
        untilPicture('page A', async () => state(0, 0), 1000, fakeClock())
      )
      expect(isVideoCheckError(empty)).equals(false)
      expect(empty.message).contains('no media reached the element')
    })

    it('throws an ordinary Error for a source no media came from: NETWORK_NO_SOURCE, or an MSE blob whose playlist was refused', async function () {
      // NETWORK_NO_SOURCE (3): a source that failed.
      const failed = await rejection(
        untilPicture('page A', async () => state(0, 3), 1000, fakeClock())
      )
      expect(isVideoCheckError(failed)).equals(false)
      expect(failed.message).contains('no media reached the element')
      // hls.js's blob: source, loading (2) and then idle (1), nothing buffered.
      const readings = [state(0, 2), state(0, 1)]
      const blob = await rejection(
        untilPicture(
          'page A',
          async () => readings.shift() ?? state(0, 1),
          1000,
          fakeClock()
        )
      )
      expect(isVideoCheckError(blob)).equals(false)
    })

    it('throws a VideoCheckError for a player whose playlist answered but whose every segment was held', async function () {
      // frozen-video holds every fragment of a second player of the path.
      const held = { ...state(0, 2), playlist: true }
      const error = await rejection(
        untilPicture('page B', async () => held, 1000, fakeClock())
      )
      expect(error).instanceOf(VideoCheckError)
      expect(error.message).contains('page B: picture never started')
    })

    it('throws a VideoCheckError once some media was buffered, though no metadata was read', async function () {
      const readings = [state(0, 2, 0, 1.5)]
      const error = await rejection(
        untilPicture(
          'page A',
          async () => readings.shift() ?? state(0, 3),
          1000,
          fakeClock()
        )
      )
      expect(error).instanceOf(VideoCheckError)
    })
  })

  describe('untilPlayed', function () {
    const options = { seconds: 4, spanMs: 12_000, targetMs: 6000, ms: 30_000 }
    /** Readings every 500 ms of the fake clock, from `at(t)`. */
    const reader =
      (clock: { t: number }, at: (t: number) => MediaCounters) => async () =>
        at(clock.t)

    it('resolves only after both the seconds of play and the span', async function () {
      const clock = fakeClock()
      const last = await untilPlayed(
        'page A',
        reader(clock, t => playing(t / 33, t * 10, t / 1000)),
        { ...options, expectAudio: true },
        clock
      )
      // Four seconds played at 4 s, but the span needs 12 s.
      expect(clock.t).equals(12_000)
      expect(last.currentTime).equals(12)
    })

    it('throws a VideoCheckError when the closing check finds no audio', async function () {
      const clock = fakeClock()
      const error = await rejection(
        untilPlayed(
          'page A',
          reader(clock, t => playing(t / 33, 0, t / 1000)),
          { ...options, expectAudio: true },
          clock
        )
      )
      expect(error).instanceOf(VideoCheckError)
      expect(error.message).equals('page A: no audio decoded')
    })

    it('throws frozen once frames stop for a target duration while not paused, before the timeout', async function () {
      const clock = fakeClock()
      const error = await rejection(
        untilPlayed(
          'page A',
          reader(clock, t =>
            playing(Math.min(t, 2000) / 33, t, Math.min(t, 2000) / 1000)
          ),
          options,
          clock
        )
      )
      expect(error).instanceOf(VideoCheckError)
      expect(error.message).contains('page A: frozen for 6000ms')
      expect(clock.t).equals(8000)
    })

    it('does not judge a window a pause is in: an element that just resumed has its next frame to come', async function () {
      const clock = fakeClock()
      const last = await untilPlayed(
        'page A',
        reader(clock, t =>
          t < 8000
            ? playing(100, 0, 1, true)
            : t <= 8500
              ? playing(100, 0, 1)
              : playing(100 + (t - 8500) / 33, 0, 1 + (t - 8500) / 1000)
        ),
        options,
        clock
      )
      expect(last.currentTime).equals(5)
      expect(clock.t).equals(12_500)
    })

    it('sums what the frames moved over the window: a reading just after a reload, no frame yet, is not frozen', async function () {
      const clock = fakeClock()
      // Playing, then reloaded at 7 s: frames 0 for a poll, then counting again.
      const last = await untilPlayed(
        'page A',
        reader(clock, t =>
          playing(t < 7000 ? 1000 + t / 33 : (t - 7500) / 33, 0, t / 1000)
        ),
        options,
        clock
      )
      expect(clock.t).equals(12_000)
      expect(last.currentTime).equals(12)
    })

    it('throws frozen for frames that stood a target duration and then reset to 0', async function () {
      const clock = fakeClock()
      const error = await rejection(
        untilPlayed(
          'page A',
          reader(clock, t =>
            playing(t < 1000 ? t / 33 : t < 7000 ? 30 : 0, 0, t / 1000)
          ),
          options,
          clock
        )
      )
      expect(error).instanceOf(VideoCheckError)
      expect(error.message).contains('page A: frozen for 6000ms')
    })

    it('judges frames that went down, the element reloaded, from 0', async function () {
      const clock = fakeClock()
      const last = await untilPlayed(
        'page A',
        reader(clock, t =>
          playing(t < 5000 ? 1000 + t / 33 : (t - 5000) / 33, 0, t / 1000)
        ),
        options,
        clock
      )
      expect(clock.t).equals(12_000)
      expect(last.frames).lessThan(1000)
    })

    it('throws a VideoCheckError on a timeout over a stalled window', async function () {
      const clock = fakeClock()
      // Frames decode and the clock creeps, but no sound comes after the first second.
      const error = await rejection(
        untilPlayed(
          'page A',
          reader(clock, t => playing(t / 33, Math.min(t, 1000), t / 100_000)),
          { ...options, seconds: 1, spanMs: 0, expectAudio: true },
          clock
        )
      )
      expect(error).instanceOf(VideoCheckError)
      expect(error.message).equals('page A: no audio decoded')
      expect(clock.t).equals(30_000)
    })

    it('throws an ordinary Error on a timeout while paused', async function () {
      const clock = fakeClock()
      const error = await rejection(
        untilPlayed(
          'page A',
          reader(clock, () => playing(5, 5, 1, true)),
          options,
          clock
        )
      )
      expect(isVideoCheckError(error)).equals(false)
      expect(error.message).equals(
        'page A: played 0.0s of 4s in 30000ms (paused: true)'
      )
    })

    it('refuses a timeout under spanMs + 2 × targetMs', async function () {
      let reads = 0
      const error = await rejection(
        untilPlayed(
          'page A',
          async () => {
            reads++
            return playing(0, 0)
          },
          { ...options, ms: 23_999 },
          fakeClock()
        )
      )
      expect(error.message).contains('under spanMs + 2 × targetMs (24000ms)')
      expect(reads).equals(0)
    })
  })
})

describe('scriptString', function () {
  it('reads back as the value it was given, in page code', function () {
    for (const value of [
      'video',
      '[data-testid="sample"] video',
      'a\\b "c" \'d\'',
      '</script><script>alert(1)</script>',
      'line\u2028break\u2029end'
    ]) {
      // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval
      expect(new Function(`return ${scriptString(value)}`)()).equals(value)
    }
  })

  it('carries no raw character that could end the script around it', function () {
    const literal = scriptString('</script>\u2028\u2029<b>')
    expect(literal).not.match(/[<>\u2028\u2029]/)
  })
})

describe('the video layer: a tool’s output, held to a cap (L112)', function () {
  /** A stand-in spawn that writes `out` and `err` to the descriptors it is handed. */
  function writing(
    out: string,
    err = '',
    status = 0
  ): { spawn: SpawnToFiles; seen: Array<Record<string, unknown>> } {
    const seen: Array<Record<string, unknown>> = []
    return {
      seen,
      spawn: (file, args, options) => {
        seen.push({ file, args, ...options })
        writeSync(options.stdio[1], out)
        writeSync(options.stdio[2], err)
        return { status }
      }
    }
  }

  it('hands the tool two files, no buffer, and reads back an output under the cap whole, leaving no file', function () {
    const dir = scratch()
    try {
      const { spawn, seen } = writing('0.5\n1.0\n', 'a warning', 3)
      const run = makeRunTool({ spawn, cap: 16, dir: () => dir })
      expect(
        run('/opt/bin/ffprobe', ['-v', 'error'], { maxBuffer: 1 })
      ).deep.equals({
        status: 3,
        stdout: '0.5\n1.0\n',
        stderr: 'a warning'
      })
      expect(Object.keys(seen[0]).sort()).deep.equals(['args', 'file', 'stdio'])
      const stdio = seen[0].stdio as unknown[]
      expect(stdio[0]).equals('ignore')
      expect(stdio[1]).a('number')
      expect(stdio[2]).a('number')
      expect(readdirSync(dir)).deep.equals([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps an output one byte over the cap whole on disk, and answers its head, a marker and its tail', function () {
    const dir = scratch()
    try {
      const out = 'abcdefghi'
      const err = '123456789'
      const run = makeRunTool({
        spawn: writing(out, err).spawn,
        cap: 8,
        dir: () => dir
      })
      const ran = run('/opt/bin/ffprobe', [])
      expect(ran.stdoutFile).a('string')
      const file = ran.stdoutFile!
      expect(file.startsWith(join(dir, 'ffprobe-'))).equals(true)
      expect(file.endsWith('.stdout')).equals(true)
      expect(readFileSync(file, 'utf8')).equals(out)
      expect(ran.stdout).equals(`abcd\n[… 1 bytes in ${file} …]\nfghi`)
      expect(ran.stderr).equals(
        `1234\n[… 1 bytes in ${file.replace(/stdout$/, 'stderr')} …]\n6789`
      )
      expect(ran.stderrFile).equals(file.replace(/stdout$/, 'stderr'))
      expect(readFileSync(ran.stderrFile!, 'utf8')).equals(err)
      expect(readdirSync(dir).sort()).deep.equals(
        [file, file.replace(/stdout$/, 'stderr')]
          .map(each => each.slice(dir.length + 1))
          .sort()
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('numbers each call’s files, and leaves none when the tool cannot start', function () {
    const dir = scratch()
    try {
      const names: string[] = []
      const run = makeRunTool({
        spawn: (_file, _args, options) => {
          names.push(String(options.stdio[1]))
          writeSync(options.stdio[1], 'x'.repeat(10))
          return { status: 0 }
        },
        cap: 4,
        dir: () => dir
      })
      const first = run('ffmpeg', []).stdoutFile!
      const second = run('ffmpeg', []).stdoutFile!
      const n = (path: string): number =>
        Number(/-(\d+)\.stdout$/.exec(path)![1])
      expect(n(second)).greaterThan(n(first))
      const broken = makeRunTool({
        spawn: () => ({
          status: null,
          error: new Error('spawn ffprobe ENOENT')
        }),
        dir: () => dir
      })
      expect(() => broken('ffprobe', [])).throws('ENOENT')
      expect(
        readdirSync(dir).filter(name => !name.startsWith('ffmpeg-'))
      ).deep.equals([])
      // The stderr file cannot be opened: the stdout one is closed and gone.
      const next = n(run('ffmpeg', []).stdoutFile!) + 1
      mkdirSync(join(dir, `ffmpeg-${next}.stderr`))
      expect(() => run('ffmpeg', [])).throws()
      expect(existsSync(join(dir, `ffmpeg-${next}.stdout`))).equals(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads the packets’ times from the file of an output over the cap, in order', async function () {
    const { frameTimes } = await import('./video')
    const dir = scratch()
    try {
      const listing = Array.from(
        { length: 2000 },
        (_, n) => `${((1999 - n) / 60).toFixed(6)}\n`
      ).join('')
      const run = makeRunTool({
        spawn: writing(listing).spawn,
        cap: 1024,
        dir: () => dir
      })
      const times = frameTimes('long.mp4', run)
      expect(times).length(2000)
      expect(times[0]).equals(0)
      expect(times[1999]).equals(Number((1999 / 60).toFixed(6)))
      expect(times.every((time, n) => n === 0 || time >= times[n - 1])).equals(
        true
      )
      const failing = makeRunTool({
        spawn: writing('', 'moov atom not found', 1).spawn,
        dir: () => dir
      })
      expect(() => frameTimes('bad.mp4', failing)).throws('moov atom not found')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads every loudness line and luma value of an output over the cap from its file', async function () {
    const { lumaDiffs, momentaryLoudness } = await import('./video')
    const dir = scratch()
    try {
      const seconds = 600
      const loudness =
        Array.from(
          { length: seconds },
          (_, n) =>
            `[Parsed_ebur128_0] t: ${n}.1      TARGET:-23 LUFS    M: -${20 + (n % 10)}.0 S:-30.0\n`
        ).join('') + '[Parsed_ebur128_0] Summary:\n    I:         -30.1 LUFS\n'
      const measured = momentaryLoudness(
        'long.mp4',
        makeRunTool({
          spawn: writing('', loudness).spawn,
          cap: 1024,
          dir: () => dir
        })
      )
      expect(measured.seconds.size).equals(seconds)
      expect(measured.seconds.get(seconds - 1)).equals('-29.0')
      expect(measured.summary).matches(/^Summary:[\s\S]*-30\.1 LUFS$/)
      const values = Array.from({ length: 500 }, (_, n) => n / 4)
      const diffs = lumaDiffs(
        { video: 'long.mp4' },
        { x: 0, y: 0, w: 2, h: 2 },
        makeRunTool({
          spawn: writing(
            values.map(v => `frame:1\nlavfi.signalstats.YAVG=${v}\n`).join('')
          ).spawn,
          cap: 1024,
          dir: () => dir
        })
      )
      expect(diffs).deep.equals(values)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('a recording’s peak level', function () {
  const answering =
    (status: number, stderr: string): RunTool =>
    () => ({ status, stdout: '', stderr })
  const input = "Input #0, mov, from 'pitch.mp4':\n  Stream #0:0: Video: h264\n"
  const sound = '  Stream #0:1(und): Audio: aac (LC), 44100 Hz\n'

  it('is FFmpeg’s max_volume', function () {
    const asked: string[][] = []
    const peak = peakLevel('pitch.mp4', (_file, args) => {
      asked.push(args)
      return answering(0, `${input}${sound}max_volume: -1.4 dB\n`)('', [])
    })
    expect(peak).equals(-1.4)
    expect(asked).has.length(1)
    expect(asked[0]).includes.members(['pitch.mp4', 'volumedetect'])
  })

  it('is null with no sound track, and the lowest there is for an empty one', function () {
    expect(peakLevel('pitch.mp4', answering(234, input))).equals(null)
    expect(
      peakLevel('pitch.mp4', answering(0, `${input}${sound}n_samples: 0\n`))
    ).equals(-Infinity)
  })

  it('throws when FFmpeg fails', function () {
    expect(() =>
      peakLevel('gone.mp4', answering(254, 'gone.mp4: No such file'))
    ).throws('gone.mp4: No such file')
    expect(() =>
      peakLevel('cut.mp4', answering(1, `${input}${sound}Invalid data`))
    ).throws('Invalid data')
  })
})
