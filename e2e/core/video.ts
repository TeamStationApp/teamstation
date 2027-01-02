import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import {
  closeSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { basename, join } from 'node:path'

import {
  eachLineOfFile,
  headTail,
  TOOL_TEXT_CAP,
  toolOutputDir
} from './cappedText'
import { masonClientEnv } from './masonHome'
import { BlockedError, HarnessError } from './result'
import { requireMasonBin } from './settings'
import { noteShortfall, SHORTFALL } from './shortfalls'
import { toolPath } from './tools'

/**
 * Free measurements of a recording, made before anyone pays to look at it. They answer
 * "is the picture up", never a pacing question: smoothness stays on the bench camera.
 */
export interface VideoInterval {
  start: number
  end: number
}

export interface VideoMeasurement {
  durationSec: number
  hasAudio: boolean
  frozen: VideoInterval[]
  black: VideoInterval[]
  silent: VideoInterval[]
}

function intervals(
  log: string,
  startPattern: RegExp,
  endPattern: RegExp,
  durationSec: number
): VideoInterval[] {
  const starts = [...log.matchAll(startPattern)].map(row => Number(row[1]))
  const ends = [...log.matchAll(endPattern)].map(row => Number(row[1]))
  return starts.map((start, index) => ({
    start,
    end: ends[index] ?? durationSec
  }))
}

export function parseMeasurement(log: string): VideoMeasurement {
  const time = /Duration: (\d+):(\d+):([\d.]+)/.exec(log)
  const durationSec =
    time == null
      ? 0
      : Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3])
  const black = [
    ...log.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)
  ].map(row => ({ start: Number(row[1]), end: Number(row[2]) }))
  return {
    durationSec,
    hasAudio: /Stream #\S+.*: Audio:/.test(log),
    frozen: intervals(
      log,
      /freeze_start: ([\d.]+)/g,
      /freeze_end: ([\d.]+)/g,
      durationSec
    ),
    black,
    silent: intervals(
      log,
      /silence_start: ([\d.]+)/g,
      /silence_end: ([\d.]+)/g,
      durationSec
    )
  }
}

export function measureVideo(
  path: string,
  ffmpeg = toolPath('ffmpeg')
): VideoMeasurement {
  const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', path], {
    encoding: 'utf8'
  })
  const hasAudio = /Stream #\S+.*: Audio:/.test(probe.stderr)
  const run = spawnSync(
    ffmpeg,
    [
      '-hide_banner',
      '-i',
      path,
      '-vf',
      'freezedetect=n=0.003:d=1,blackdetect=d=0.5:pix_th=0.1',
      ...(hasAudio ? ['-af', 'silencedetect=n=-50dB:d=1'] : []),
      '-f',
      'null',
      '-'
    ],
    { encoding: 'utf8' }
  )
  if (run.status !== 0) {
    throw new Error(`ffmpeg could not read ${path}: ${run.stderr.slice(-300)}`)
  }
  return parseMeasurement(run.stderr)
}

/** What is wrong with the recording, in words a report can carry. */
export function videoProblems(
  measured: VideoMeasurement,
  options: { expectAudio?: boolean } = {}
): string[] {
  const total = (rows: VideoInterval[]): number =>
    rows.reduce((sum, row) => sum + (row.end - row.start), 0)
  const problems: string[] = []
  const add = (name: string, rows: VideoInterval[]): void => {
    if (rows.length > 0) {
      problems.push(`${name} for ${total(rows).toFixed(1)}s`)
    }
  }
  add('frozen', measured.frozen)
  add('black', measured.black)
  add('silent', measured.silent)
  if (options.expectAudio === true && !measured.hasAudio) {
    problems.push('no audio track')
  }
  return problems
}

/** A grid of frames, the only form of video an AI judge is shown. */
export function contactSheet(
  path: string,
  outPath: string,
  ffmpeg = toolPath('ffmpeg')
): void {
  const run = spawnSync(
    ffmpeg,
    [
      '-hide_banner',
      '-y',
      '-i',
      path,
      '-vf',
      'fps=1,scale=480:-2,tile=3x3',
      '-frames:v',
      '1',
      outPath
    ],
    { encoding: 'utf8' }
  )
  if (run.status !== 0) {
    throw new Error(`ffmpeg could not sheet ${path}: ${run.stderr.slice(-300)}`)
  }
}

/**
 * The local work a rig asks of a recording: frames read off it, text read
 * off its frames, and frames put together into one. A recording itself is
 * always maestro-d's (`recordScreen` below); FFmpeg and macOS Vision run
 * here, in the assertion layer, and their scratch is under the run's
 * directory.
 */

/**
 * How the layer runs a tool: `makeRunTool`'s, or a stand-in. `maxBuffer` is
 * ignored by `makeRunTool` (its output goes to files) and kept for the
 * stand-ins. `stdoutFile` (`stderrFile`) is set only when stdout (stderr)
 * was over the cap: then `stdout` (`stderr`) is its head, a marker line and
 * its tail, and the file holds all of it. A parser that needs every line
 * reads them through `eachOutputLine`.
 */
export type RunTool = (
  file: string,
  args: string[],
  options?: { maxBuffer?: number }
) => {
  status: number | null
  stdout: string
  stderr: string
  stdoutFile?: string
  stderrFile?: string
}

/**
 * Hands each line of a tool's `stream` to `take`: from the file that holds
 * it whole when it was over the cap (a chunk at a time, never one string),
 * else from its text.
 */
export function eachOutputLine(
  ran: ReturnType<RunTool>,
  stream: 'stdout' | 'stderr',
  take: (line: string) => void
): void {
  const file = stream === 'stdout' ? ran.stdoutFile : ran.stderrFile
  if (file != null) eachLineOfFile(file, take)
  else ran[stream].split('\n').forEach(take)
}

/** How `makeRunTool` starts a tool whose output goes to two open files: `spawnSync`, or a stand-in. */
export type SpawnToFiles = (
  file: string,
  args: string[],
  options: { stdio: ['ignore', number, number] }
) => { status: number | null; error?: Error }

/** How the layer streams a tool's raw output: `spawn`, or a stand-in. */
export type StreamTool = typeof spawn

/**
 * Reads a child's stderr as it comes and keeps only its last `keep`
 * characters. A pipe nobody reads fills at 64 KB, and FFmpeg then blocks on
 * its next log line: reading a long phone recording, whose repeated
 * timestamps log a line a frame, hung for hours.
 */
function stderrTail(child: ChildProcess, keep = 2000): () => string {
  let tail = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    tail = (tail + chunk.toString('utf8')).slice(-keep)
  })
  return () => tail.trim()
}

/** How a streamed FFmpeg run failed: its exit and the end of its log. */
const exitAndLog = (code: number | null, log: string): string =>
  `exit ${code}${log === '' ? '' : `: ${log.slice(-300)}`}`

/** Which runTool call this is in the process: names its output files. */
let toolCalls = 0

/**
 * The text of a tool's output file: whole, the file then removed, when it
 * is no longer than `cap`; else its head and tail, read in place, and the
 * file kept.
 */
function readOutput(
  path: string,
  fd: number,
  cap: number
): { text: string; file?: string } {
  const size = fstatSync(fd).size
  if (size <= cap) {
    const text = readFileSync(path, 'utf8')
    unlinkSync(path)
    return { text }
  }
  const half = Math.floor(cap / 2)
  const kept = Buffer.alloc(half * 2)
  readSync(fd, kept, 0, half, 0)
  readSync(fd, kept, half, half, size - half)
  return { text: headTail(kept, size, cap, path), file: path }
}

/**
 * A RunTool whose tool writes its stdout and stderr straight to files in
 * `dir()` (the run's `tool-output/`), so the harness holds none of it while
 * it runs. Each stream is read back whole when it is at most `cap` bytes,
 * and as its head and tail otherwise, the whole kept on disk (L112: no read
 * builds a string over V8's limit).
 */
export function makeRunTool({
  spawn = spawnSync,
  cap = TOOL_TEXT_CAP,
  dir = toolOutputDir
}: {
  spawn?: SpawnToFiles
  cap?: number
  dir?: () => string
} = {}): RunTool {
  return (file, args) => {
    const stem = join(dir(), `${basename(file)}-${++toolCalls}`)
    const outPath = `${stem}.stdout`
    const errPath = `${stem}.stderr`
    const outFd = openSync(outPath, 'w+')
    let errFd: number
    try {
      errFd = openSync(errPath, 'w+')
    } catch (error) {
      closeSync(outFd)
      unlinkSync(outPath)
      throw error
    }
    try {
      const ran = spawn(file, args, { stdio: ['ignore', outFd, errFd] })
      if (ran.error != null) {
        unlinkSync(outPath)
        unlinkSync(errPath)
        throw ran.error
      }
      const out = readOutput(outPath, outFd, cap)
      const err = readOutput(errPath, errFd, cap)
      return {
        status: ran.status,
        stdout: out.text,
        stderr: err.text,
        ...(out.file == null ? {} : { stdoutFile: out.file }),
        ...(err.file == null ? {} : { stderrFile: err.file })
      }
    } finally {
      closeSync(outFd)
      closeSync(errFd)
    }
  }
}

const runTool: RunTool = makeRunTool()

/** What the device must answer to be recorded through maestro-d. */
export interface RecordableDevice {
  startRecording: (options: { path: string }) => Promise<unknown>
  stopRecording: (options: { path: string }) => Promise<unknown>
  artifact: (file: string) => Promise<Uint8Array>
}

/**
 * The recording a `stopRecording` step names in its data, or the name asked
 * for. A phone answers the file itself, a browser `{ path, durationMs, frames }`.
 */
export function recordingOf(result: unknown, name: string): string {
  const data = (result as { data?: unknown } | null)?.data
  const file =
    data != null && typeof data === 'object'
      ? (data as { path?: unknown }).path
      : data
  return typeof file === 'string' && file !== ''
    ? file
    : `recordings/${name}.mp4`
}

/**
 * Records the device's screen through maestro-d around `action`, and keeps
 * the recording as `<runDir>/<name>.mp4`, which it answers with the time
 * its start was answered (`startedAtMs`) and the time its stop was answered
 * (`stoppedAtMs`), both ms since 1970, to place moments in it. A device may
 * begin drawing its recording a moment after its start is answered, so a
 * frame placed from `startedAtMs` can read early; its last frame is drawn
 * before the stop is answered, so a frame placed back from `stoppedAtMs`
 * never reads early. The recording is stopped whatever the action does; a
 * failed action keeps its recording as evidence and still fails.
 */
export async function recordScreen(
  device: RecordableDevice,
  runDir: string,
  name: string,
  action: () => Promise<void>,
  now: () => number = Date.now
): Promise<{ file: string; startedAtMs: number; stoppedAtMs: number }> {
  await device.startRecording({ path: name })
  const startedAtMs = now()
  let failure: Error | undefined
  try {
    await action()
  } catch (error) {
    failure = error instanceof Error ? error : new Error(JSON.stringify(error))
  }
  const stopped = await device.stopRecording({ path: name })
  const stoppedAtMs = now()
  mkdirSync(runDir, { recursive: true })
  const file = join(runDir, `${name}.mp4`)
  writeFileSync(file, await device.artifact(recordingOf(stopped, name)))
  if (failure !== undefined) throw failure
  return { file, startedAtMs, stoppedAtMs }
}

/**
 * `recordScreen` for a film a check measures: when the action ran to its
 * end and the device then gives no recording, nothing was seen to fail, so
 * it is the harness's error and not the scenario's failure.
 */
export async function recordMeasured(
  device: RecordableDevice,
  runDir: string,
  name: string,
  action: () => Promise<void>
): Promise<Awaited<ReturnType<typeof recordScreen>>> {
  let acted = false
  try {
    return await recordScreen(device, runDir, name, async () => {
      await action()
      acted = true
    })
  } catch (error) {
    if (!acted) throw error
    throw new HarnessError(
      `the recording ${name} was lost: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/** A page being recorded: how it stops and its recording is written. */
export interface PageRecording {
  /** Fails when the recording is lost. */
  stop: () => Promise<void>
  /**
   * For a scenario that failed: a recording lost is noted beside it, as
   * `<path>.log`, so it never hides why the scenario failed. Never rejects.
   */
  stopAfterFailure: () => Promise<void>
}

/**
 * Records the page's screen through Mason and, at `stop`, writes the
 * recording to `path` (an `.mp4`, whose file name names the recording).
 */
export async function recordPage(
  web: { m: RecordableDevice },
  path: string
): Promise<PageRecording> {
  const name = basename(path, '.mp4')
  await web.m.startRecording({ path: name })
  const stop = async (): Promise<void> => {
    const stopped = await web.m.stopRecording({ path: name })
    writeFileSync(path, await web.m.artifact(recordingOf(stopped, name)))
  }
  return {
    stop,
    stopAfterFailure: async () => {
      try {
        await stop()
      } catch (error) {
        try {
          writeFileSync(`${path}.log`, `No recording: ${String(error)}\n`)
        } catch {
          // A disk that takes no note either: the scenario's error says more.
        }
      }
    }
  }
}

/**
 * `recordScreen` for a film kept only for review, which no check reads: when
 * the recording does not start, stop or come back, `lost` is told why and
 * the action's own outcome stands.
 */
export async function filmForReview(
  device: RecordableDevice,
  runDir: string,
  name: string,
  action: () => Promise<void>,
  lost: (reason: string) => void
): Promise<void> {
  const say = (error: unknown): void => {
    lost(
      `the review film ${name} was lost: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  let ran = false
  const outcome: { failure?: Error } = {}
  try {
    await recordScreen(device, runDir, name, async () => {
      ran = true
      try {
        await action()
      } catch (error) {
        outcome.failure =
          error instanceof Error ? error : new Error(JSON.stringify(error))
      }
    })
  } catch (error) {
    say(error)
    if (!ran) await action()
  }
  if (outcome.failure != null) throw outcome.failure
}

/** The reason's prefix for a phone whose screen Mason does not stream at the rate asked. */
export const SCREEN_STREAM_GAP = 'mason-gap:screen-stream-60fps'

/** A screen being streamed to a file: whether it still runs, and how it stops. */
export interface ScreenStream {
  /** Throws, Blocked with the gap, once the stream has ended before `stop`. */
  alive: () => void
  /** Stops the stream and waits for its file to be finished. */
  stop: () => Promise<void>
}

/** How long a stopped `mason stream` has to finish its file before it is killed. */
export const SCREEN_STREAM_STOP_MS = 60_000

/**
 * Streams a leased device's screen into `file` through the run's Mason
 * client (`mason stream --device <id> --fps <fps> -o <file>`), a client
 * command run with the run's Mason homes (HOME is `TS_E2E_MASON_HOME`,
 * never ~/.mason). A stream that could not run, that ends before it is
 * stopped (with any exit code), that fails as it stops, or that has not
 * finished its file `stopMs` after it was told to stop (it is then killed)
 * is Blocked `mason-gap:screen-stream-60fps`, naming its exit and the end of
 * what it said: Mason did not stream that screen at that rate.
 */
export function streamScreen(
  device: string,
  file: string,
  options: {
    fps: number
    spawnTool?: StreamTool
    bin?: () => string
    env?: () => NodeJS.ProcessEnv
    stopMs?: number
  }
): ScreenStream {
  const child = (options.spawnTool ?? spawn)(
    (options.bin ?? requireMasonBin)(),
    ['stream', '--device', device, '--fps', String(options.fps), '-o', file],
    {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: (options.env ?? masonClientEnv)()
    }
  )
  const said = stderrTail(child)
  let ended: { code: number | null; signal: NodeJS.Signals | null } | undefined
  // Why the stream could not run or be signalled: a spawn's own 'error'.
  let broke: string | undefined
  let stopping = false
  // Whether it ended, or broke, before `stop` asked it to.
  let early = false
  const closed = new Promise<void>(resolve => {
    child.once(
      'close',
      (code: number | null, signal: NodeJS.Signals | null) => {
        ended = { code, signal }
        if (!stopping) early = true
        resolve()
      }
    )
    // Settled by either event: a spawn that failed may never close.
    child.on('error', (error: Error) => {
      broke ??= error.message
      if (!stopping) early = true
      resolve()
    })
  })
  const refused = (how: string): BlockedError =>
    new BlockedError(
      `${SCREEN_STREAM_GAP}: Mason's stream of ${device} at ${options.fps} fps ${how}${said() === '' ? '' : `: ${said().slice(-300)}`}`
    )
  const exit = (): string =>
    broke != null
      ? `could not run: ${broke}`
      : `exit ${String(ended?.code ?? ended?.signal)}`
  return {
    alive: () => {
      if ((ended != null || broke != null) && !stopping) {
        throw refused(`ended early (${exit()})`)
      }
    },
    stop: async () => {
      stopping = true
      if (ended == null && broke == null) child.kill('SIGINT')
      let timer: ReturnType<typeof setTimeout> | undefined
      const finished = await Promise.race([
        closed.then(() => true),
        new Promise<boolean>(resolve => {
          timer = setTimeout(() => {
            resolve(false)
          }, options.stopMs ?? SCREEN_STREAM_STOP_MS)
        })
      ])
      clearTimeout(timer)
      if (!finished) {
        child.kill('SIGKILL')
        throw refused(
          `did not finish its file within ${String(options.stopMs ?? SCREEN_STREAM_STOP_MS)} ms of being stopped, and was killed`
        )
      }
      if (early) throw refused(`ended early (${exit()})`)
      if (broke != null) throw refused(`failed (${broke})`)
      const { code, signal } = ended!
      if (code !== 0 && signal !== 'SIGINT' && code !== 130) {
        throw refused(`failed (exit ${String(code ?? signal)})`)
      }
    }
  }
}

/**
 * Runs `body` while `stream` records, then stops the stream. When the body
 * threw, its error is the one thrown: a failed assertion or gesture is a
 * failure, never hidden behind the stream's own Blocked stop (a stream that
 * ended during the abort), which is only said. When the body passed, the
 * stop's error (Blocked with the gap) is thrown.
 */
export async function whileStreaming<T>(
  stream: Pick<ScreenStream, 'stop'>,
  body: () => Promise<T>,
  say: (line: string) => void = console.log
): Promise<T> {
  let result: T
  try {
    result = await body()
  } catch (error) {
    try {
      await stream.stop()
    } catch (stopped) {
      say(
        `the screen stream also failed to stop, after the body failed: ${stopped instanceof Error ? stopped.message : String(stopped)}`
      )
    }
    throw error
  }
  await stream.stop()
  return result
}

/** A recording's picture size, read from FFmpeg's description of it. */
export function videoSize(
  file: string,
  run: RunTool = runTool
): { width: number; height: number } {
  const probe = run(toolPath('ffmpeg'), ['-hide_banner', '-i', file])
  const found = /Stream #\S+.*: Video:.*?\b(\d{2,5})x(\d{2,5})\b/.exec(
    probe.stderr
  )
  if (found == null) throw new Error(`ffmpeg sees no picture in ${file}`)
  return { width: Number(found[1]), height: Number(found[2]) }
}

/** A recording's length in seconds. */
export function videoSeconds(file: string, run: RunTool = runTool): number {
  const measured = parseMeasurement(
    run(toolPath('ffmpeg'), ['-hide_banner', '-i', file]).stderr
  )
  if (!(measured.durationSec > 0))
    throw new Error(`ffmpeg reads no duration from ${file}`)
  return measured.durationSec
}

/** Where a phone's screen sits in a recording's picture. */
export interface FrameCrop {
  width: number
  height: number
  x: number
  y: number
  /** A quarter turn, clockwise or not, to stand a sideways app upright. */
  turn?: 'cw' | 'ccw'
}

/** One grayscale frame, row by row. */
export interface GrayFrame {
  width: number
  height: number
  data: Uint8Array
}

/** How many columns down the middle of the crop a frame keeps. */
export const STRIP = 16

/** Raw grayscale bytes as frames of `width` by `height`. */
export function splitFrames(
  raw: Uint8Array,
  width: number,
  height: number
): GrayFrame[] {
  const size = width * height
  const out: GrayFrame[] = []
  for (let at = 0; at + size <= raw.length; at += size)
    out.push({ width, height, data: raw.subarray(at, at + size) })
  return out
}

/**
 * Every frame of a recording, once each, cropped, upright, in grayscale, as
 * the strip down the crop's middle that an edge is followed down. A frame's
 * number is not its time: a phone's frames are unevenly apart.
 */
export async function frames(
  file: string,
  crop: FrameCrop,
  run: StreamTool = spawn
): Promise<GrayFrame[]> {
  const turned = crop.turn != null
  const width = turned ? crop.height : crop.width
  const height = turned ? crop.width : crop.height
  const strip = Math.min(STRIP, width)
  const ffmpeg = run(
    toolPath('ffmpeg'),
    [
      ...['-nostdin', '-loglevel', 'error', '-i', file],
      '-vf',
      [
        `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`,
        ...(crop.turn == null
          ? []
          : [`transpose=${crop.turn === 'cw' ? 1 : 2}`]),
        // Only the strip down the middle: a whole phone's frames for half a
        // minute would be hundreds of MB.
        `crop=${strip}:ih:(iw-${strip})/2:0`,
        'format=gray'
      ].join(','),
      // A phone films a frame when its screen changes. Without this FFmpeg
      // repeats frames to fill a steady rate, and a move reads as stops.
      ...['-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1']
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )
  const log = stderrTail(ffmpeg)
  const chunks: Buffer[] = []
  ffmpeg.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
  await new Promise<void>((resolve, reject) => {
    ffmpeg.on('error', reject)
    ffmpeg.on('close', code => {
      if (code === 0) resolve()
      else
        reject(
          new Error(`ffmpeg could not read ${file}: ${exitAndLog(code, log())}`)
        )
    })
  })
  return splitFrames(Buffer.concat(chunks), strip, height)
}

/** A recording's text at one moment. */
export interface FrameText {
  /** The frame's time from the recording's start, in seconds. */
  atSec: number
  lines: string[]
}

/** The macOS Vision reader this layer runs on frames. */
export const OCR_SCRIPT = join(__dirname, 'ocrFrames.swift')

/**
 * The text of each picture, read with macOS Vision (ocrFrames.swift), each
 * line top to bottom.
 */
export function screenshotText(
  paths: string[],
  run: RunTool = runTool
): Array<{ file: string; lines: string[] }> {
  // Vision through swift is not Mason's: the run reports it among its shortfalls.
  noteShortfall(SHORTFALL.swift)
  const read = run('swift', [OCR_SCRIPT, ...paths])
  if (read.status !== 0)
    throw new Error(`the pictures were not read: ${read.stderr.slice(-300)}`)
  const texts: Array<{ file: string; lines: string[] }> = []
  eachOutputLine(read, 'stdout', line => {
    if (line.startsWith('{'))
      texts.push(JSON.parse(line) as { file: string; lines: string[] })
  })
  return texts
}

/**
 * The text of a recording from `fromSec` to `toSec`, `fps` frames a second,
 * read with macOS Vision (ocrFrames.swift), each line top to bottom. The
 * frames are written under `scratch` and removed after.
 */
export function framesText(
  file: string,
  scratch: string,
  fromSec: number,
  toSec: number,
  fps = 4,
  run: RunTool = runTool
): FrameText[] {
  const from = Math.max(0, fromSec)
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'frames-'))
  try {
    const cut = run(toolPath('ffmpeg'), [
      ...['-v', 'error', '-ss', String(from), '-i', file],
      ...['-t', String(Math.max(0, toSec - from)), '-vf', `fps=${fps}`],
      join(dir, 'f%04d.png')
    ])
    if (cut.status !== 0)
      throw new Error(`ffmpeg could not cut ${file}: ${cut.stderr.slice(-300)}`)
    const names = readdirSync(dir)
      .filter(name => name.endsWith('.png'))
      .sort()
    if (names.length === 0) return []
    return screenshotText(
      names.map(name => join(dir, name)),
      run
    ).map(frame => ({
      atSec: from + names.indexOf(frame.file.split('/').at(-1)!) / fps,
      lines: frame.lines
    }))
  } finally {
    for (const name of readdirSync(dir)) unlinkSync(join(dir, name))
    rmdirSync(dir)
  }
}

/** The text of a recording's last `seconds`, as `framesText` reads it. */
export function lastFramesText(
  file: string,
  scratch: string,
  seconds = 8,
  fps = 4,
  run: RunTool = runTool
): FrameText[] {
  const duration = videoSeconds(file, run)
  return framesText(
    file,
    scratch,
    Math.max(0, duration - seconds),
    duration,
    fps,
    run
  )
}

/** One picture of a series to encode, and when it was painted, in seconds. */
export interface PaintedFrame {
  image: Uint8Array
  at: number
}

/**
 * Puts painted frames together into an MP4 at `out`, each shown until the
 * next (the last for half a second), at 30 frames a second. With `seconds`
 * the video is cut there, for a clip whose length matters: how long FFmpeg
 * shows the last picture depends on its version. The pictures are written
 * under `scratch` and removed after, whatever FFmpeg does.
 */
export function encode(
  painted: PaintedFrame[],
  out: string,
  scratch: string,
  run: RunTool = runTool,
  seconds?: number
): void {
  if (painted.length === 0) throw new Error('No frames were painted')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'encode-'))
  try {
    const files = painted.map((frame, i) => {
      const file = join(dir, `frame-${String(i).padStart(5, '0')}.jpg`)
      writeFileSync(file, frame.image)
      return file
    })
    const list = painted.flatMap((frame, i) => [
      `file '${files[i]}'`,
      `duration ${Math.max(0.001, (painted[i + 1]?.at ?? frame.at + 0.5) - frame.at).toFixed(3)}`
    ])
    // The last frame again: FFmpeg's concat leaves the last duration out.
    list.push(`file '${files[files.length - 1]}'`)
    writeFileSync(join(dir, 'frames.txt'), `${list.join('\n')}\n`)
    const made = run(toolPath('ffmpeg'), [
      ...['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0'],
      ...['-i', join(dir, 'frames.txt')],
      ...['-vf', 'fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2'],
      ...(seconds == null ? [] : ['-t', String(seconds)]),
      ...['-pix_fmt', 'yuv420p', out]
    ])
    if (made.status !== 0) throw new Error(`FFmpeg failed: ${made.stderr}`)
  } finally {
    for (const name of readdirSync(dir)) unlinkSync(join(dir, name))
    rmdirSync(dir)
  }
}

/**
 * Runs the run's FFmpeg (`toolPath`) with `args`, to make a file a scenario
 * uploads, such as a sponsor reel encoded under a rate cap. Spawned, not run
 * synchronously: a sweep runs several scenarios in one process, and a
 * blocking encode would stall them all. Rejects with the end of FFmpeg's log
 * when it fails, or when it cannot be started.
 */
export async function runFfmpeg(
  args: string[],
  run: StreamTool = spawn
): Promise<void> {
  const ffmpeg = toolPath('ffmpeg')
  const child = run(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  const log = stderrTail(child)
  await new Promise<void>((resolve, reject) => {
    child.on('error', error => {
      reject(new Error(`FFmpeg (${ffmpeg}) could not start: ${error.message}`))
    })
    child.on('close', code => {
      if (code === 0) resolve()
      else
        reject(
          new Error(`FFmpeg (${ffmpeg}) failed: ${exitAndLog(code, log())}`)
        )
    })
  })
}

/**
 * What the run's FFmpeg complains of while it decodes the whole of `input`, a
 * file or a playlist's URL: '' for one that decodes cleanly. Rejects only
 * when FFmpeg cannot be started; a decode that fails is a complaint too.
 */
export async function decodeComplaints(
  input: string,
  run: StreamTool = spawn
): Promise<string> {
  const ffmpeg = toolPath('ffmpeg')
  const child = run(
    ffmpeg,
    ['-nostdin', '-hide_banner', '-v', 'error', '-i', input, '-f', 'null', '-'],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
  const log = stderrTail(child)
  return await new Promise<string>((resolve, reject) => {
    child.on('error', error => {
      reject(new Error(`FFmpeg (${ffmpeg}) could not start: ${error.message}`))
    })
    child.on('close', code => {
      const said = log()
      resolve(code === 0 || said !== '' ? said : `exit ${code}`)
    })
  })
}

/**
 * Every video frame's presentation time in a recording, in seconds and in
 * order, as ffprobe lists its packets.
 */
export function frameTimes(file: string, run: RunTool = runTool): number[] {
  const probe = run(
    toolPath('ffprobe'),
    [
      ...['-v', 'error', '-select_streams', 'v:0'],
      ...['-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file]
    ],
    { maxBuffer: 1 << 28 }
  )
  if (probe.status !== 0) {
    throw new Error(`ffprobe could not read ${file}: ${probe.stderr}`)
  }
  const times: number[] = []
  const take = (line: string): void => {
    if (line.trim() !== '') times.push(Number(line))
  }
  // Over the cap, the whole list is only on disk: read it a chunk at a time, never as one string.
  eachOutputLine(probe, 'stdout', take)
  return times.sort((a, b) => a - b)
}

/**
 * How long a recording lasts, in seconds, as its container says: past its
 * last frame's presentation time when the screen held still at its end (an
 * iPhone's recording draws no frame while nothing moves). Undefined when
 * ffprobe gives no number.
 */
export function recordingSeconds(
  file: string,
  run: RunTool = runTool
): number | undefined {
  const probe = run(toolPath('ffprobe'), [
    ...['-v', 'error', '-show_entries', 'format=duration'],
    ...['-of', 'csv=p=0', file]
  ])
  if (probe.status !== 0) {
    throw new Error(`ffprobe could not read ${file}: ${probe.stderr}`)
  }
  const seconds = Number(String(probe.stdout ?? '').trim())
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
}

/**
 * Each whole frame of a recording, `width` by `height`, in grayscale, handed
 * to `onFrame` one at a time as FFmpeg decodes it and never kept: a long
 * recording's frames would not fit in memory. A frame's `data` is reused for
 * the next, so `onFrame` reads it before it returns. Answers how many frames
 * there were.
 */
export async function eachGrayFrame(
  file: string,
  size: { width: number; height: number },
  onFrame: (frame: GrayFrame, n: number) => void,
  run: StreamTool = spawn
): Promise<number> {
  const bytes = size.width * size.height
  const buffer = new Uint8Array(bytes)
  const frame: GrayFrame = { ...size, data: buffer }
  let filled = 0
  let n = 0
  const ffmpeg = run(
    toolPath('ffmpeg'),
    [
      ...['-nostdin', '-loglevel', 'error', '-i', file],
      ...['-map', '0:v:0', '-fps_mode', 'passthrough'],
      ...['-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1']
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )
  const log = stderrTail(ffmpeg)
  ffmpeg.stdout?.on('data', (chunk: Buffer) => {
    let offset = 0
    while (offset < chunk.length) {
      const take = Math.min(bytes - filled, chunk.length - offset)
      buffer.set(chunk.subarray(offset, offset + take), filled)
      filled += take
      offset += take
      if (filled === bytes) {
        onFrame(frame, n++)
        filled = 0
      }
    }
  })
  await new Promise<void>((resolve, reject) => {
    ffmpeg.on('error', reject)
    ffmpeg.on('close', code => {
      if (code === 0) resolve()
      else
        reject(
          new Error(`ffmpeg could not read ${file}: ${exitAndLog(code, log())}`)
        )
    })
  })
  return n
}

/**
 * The first frame of a video or picture file, raw: one byte a pixel in
 * `gray`, three in `rgb24`, scaled to `width` by `height` when both are
 * given. Null when FFmpeg decodes no frame from it.
 */
export async function decodeFirstFrame(
  file: string,
  options: { pixFmt: 'gray' | 'rgb24'; width?: number; height?: number },
  run: StreamTool = spawn
): Promise<Uint8Array | null> {
  const scale =
    options.width == null || options.height == null
      ? []
      : ['-vf', `scale=${options.width}:${options.height}`]
  const ffmpeg = run(
    toolPath('ffmpeg'),
    [
      ...['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', file],
      ...scale,
      ...['-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', options.pixFmt],
      'pipe:1'
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )
  stderrTail(ffmpeg)
  const chunks: Buffer[] = []
  ffmpeg.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
  const code = await new Promise<number | null>(resolve => {
    ffmpeg.on('error', () => {
      resolve(null)
    })
    ffmpeg.on('close', resolve)
  })
  const bytes = Buffer.concat(chunks)
  return code === 0 && bytes.length > 0 ? new Uint8Array(bytes) : null
}

/** What `hlsFixture` encodes: a test picture with no sound, as H.264 HLS. */
export interface HlsFixtureOptions {
  seconds: number
  /** `<width>x<height>`. */
  size: string
  fps: number
  /** Frames between keyframes. */
  gop: number
  segmentSeconds: number
}

/**
 * Encodes a test picture into `dir` as an event playlist with no end,
 * `master.m3u8`, and its `.ts` segments, as a live stream still being
 * written looks; answers the files' names, the playlist first.
 */
export function hlsFixture(
  dir: string,
  options: HlsFixtureOptions,
  run: RunTool = runTool
): string[] {
  mkdirSync(dir, { recursive: true })
  const made = run(toolPath('ffmpeg'), [
    ...['-hide_banner', '-loglevel', 'error', '-y'],
    ...[
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${options.size}:rate=${options.fps}`
    ],
    ...['-t', String(options.seconds), '-an'],
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-g', String(options.gop)],
    ...['-f', 'hls', '-hls_time', String(options.segmentSeconds)],
    ...['-hls_list_size', '0', '-hls_playlist_type', 'event'],
    ...['-hls_flags', 'omit_endlist', join(dir, 'master.m3u8')]
  ])
  if (made.status !== 0) throw new Error(`FFmpeg failed: ${made.stderr}`)
  return [
    'master.m3u8',
    ...readdirSync(dir)
      .filter(name => name.endsWith('.ts'))
      .sort()
  ]
}

/** A rectangle of a picture's own pixels, its corner and its size. */
export interface PixelRect {
  x: number
  y: number
  w: number
  h: number
}

const evenPixels = (value: number): number =>
  Math.max(2, Math.floor(value / 2) * 2)

/**
 * The mean luma difference between each picture and the one before it,
 * inside `rect`, for a numbered PNG sequence (`%06d.png`) or a video: one
 * FFmpeg pass, crop, `tblend` difference against the previous frame, and
 * `signalstats`' mean of it. Entry `i` compares picture `i + 1` with picture
 * `i`, so the series is one shorter than the pictures.
 */
export function lumaDiffs(
  input: { pattern: string } | { video: string },
  rect: PixelRect,
  run: RunTool = runTool
): number[] {
  const source =
    'pattern' in input
      ? ['-framerate', '1', '-i', input.pattern]
      : ['-i', input.video]
  const filter =
    `crop=${evenPixels(rect.w)}:${evenPixels(rect.h)}:${Math.round(rect.x)}:${Math.round(rect.y)},` +
    'format=gray,tblend=all_mode=difference,signalstats,' +
    'metadata=print:key=lavfi.signalstats.YAVG:file=-'
  const ran = run(toolPath('ffmpeg'), [
    ...['-nostdin', '-loglevel', 'error', ...source],
    ...['-vf', filter, '-f', 'null', '-']
  ])
  if (ran.status !== 0) {
    throw new Error(`ffmpeg could not compare the pictures: ${ran.stderr}`)
  }
  // `tblend` emits from the second picture on: one value a pair.
  const diffs: number[] = []
  eachOutputLine(ran, 'stdout', line => {
    for (const match of line.matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g))
      diffs.push(Number(match[1]))
  })
  return diffs
}

/**
 * Cuts `box` out of a PNG to `scratch`, scaled to 160 px high, dark on light
 * and with a white margin: `digits` inverts it (a burned-in counter), `white`
 * keeps only the brightest pixels, black on white (a burned-in name).
 */
export function cutBox(
  png: string,
  box: PixelRect,
  scratch: string,
  mode: 'digits' | 'white',
  run: RunTool = runTool
): void {
  const crop = `crop=${Math.round(box.w)}:${Math.round(box.h)}:${Math.round(box.x)}:${Math.round(box.y)},scale=-2:160,format=gray,`
  const ink = mode === 'digits' ? 'negate' : "lut=c0='if(gt(val,235),0,255)'"
  const cut = run(toolPath('ffmpeg'), [
    ...['-nostdin', '-loglevel', 'error', '-i', png],
    ...['-vf', `${crop}${ink},pad=iw+120:ih+40:60:20:white`],
    ...['-frames:v', '1', '-y', scratch]
  ])
  if (cut.status !== 0) {
    throw new Error(`ffmpeg could not cut the box: ${cut.stderr}`)
  }
}

/**
 * The white text inside `box` of a PNG (a burned-in name), read with
 * tesseract on one line from the `white` cut `cutBox` leaves at `scratch`.
 * The cut's margin matters: tesseract drops a character that touches the edge.
 */
export function ocrBox(
  png: string,
  box: PixelRect,
  scratch: string,
  run: RunTool = runTool
): string {
  cutBox(png, box, scratch, 'white', run)
  const read = run(toolPath('tesseract'), [scratch, 'stdout', '--psm', '7'])
  if (read.status !== 0) {
    throw new Error(`tesseract could not read the box: ${read.stderr}`)
  }
  return read.stdout.trim()
}

/**
 * The digits on a picture `cutBox` has left at `scratch`, read with tesseract
 * on one line and as digits alone, so a 0 is never an O. For a counter in a
 * font no digit matcher knows.
 */
export function ocrDigits(scratch: string, run: RunTool = runTool): string {
  const read = run(toolPath('tesseract'), [
    ...[scratch, 'stdout', '--psm', '7'],
    ...['-c', 'tessedit_char_whitelist=0123456789']
  ])
  if (read.status !== 0) {
    throw new Error(`tesseract could not read the digits: ${read.stderr}`)
  }
  return read.stdout.trim()
}

/**
 * A recording's pictures as a numbered PNG sequence in `dir` (`000001.png`
 * …), `fps` a second, each with its time from the recording's start.
 */
export function stillFrames(
  file: string,
  dir: string,
  fps: number,
  run: RunTool = runTool
): Array<{ file: string; atSec: number }> {
  mkdirSync(dir, { recursive: true })
  const cut = run(toolPath('ffmpeg'), [
    ...['-nostdin', '-loglevel', 'error', '-i', file],
    ...['-vf', `fps=${fps}`, '-start_number', '1', join(dir, '%06d.png')]
  ])
  if (cut.status !== 0) {
    throw new Error(`ffmpeg could not cut ${file}: ${cut.stderr}`)
  }
  return readdirSync(dir)
    .filter(name => /^\d{6}\.png$/.test(name))
    .sort()
    .map((name, index) => ({ file: join(dir, name), atSec: index / fps }))
}

/** Whether FFmpeg sees a sound track in a recording. */
export function hasAudio(file: string, run: RunTool = runTool): boolean {
  return /Stream #\S+.*: Audio:/.test(
    run(toolPath('ffmpeg'), ['-hide_banner', '-i', file]).stderr
  )
}

/**
 * A recording's loudest sample in dBFS, as FFmpeg's volumedetect reads it: a
 * click far shorter than a loudness window still shows. Null when it has no
 * sound track, `-Infinity` when the track holds no sound at all.
 */
export function peakLevel(file: string, run: RunTool = runTool): number | null {
  const measured = run(toolPath('ffmpeg'), [
    ...['-nostdin', '-hide_banner', '-i', file],
    ...['-vn', '-af', 'volumedetect', '-f', 'null', '-']
  ])
  const opened = measured.stderr.includes('Input #0')
  if (opened && !/Stream #\S+.*: Audio:/.test(measured.stderr)) return null
  if (measured.status !== 0) {
    throw new Error(
      `ffmpeg measured no volume in ${file}: ${measured.stderr.slice(-300)}`
    )
  }
  const peak = /max_volume: (-?[\d.]+) dB/.exec(measured.stderr)
  return peak == null ? -Infinity : Number(peak[1])
}

/**
 * A recording's loudness, as FFmpeg's ebur128 filter measures it: each
 * second's first momentary loudness in LUFS (or `-inf`), by whole second,
 * and the filter's closing summary.
 */
export function momentaryLoudness(
  file: string,
  run: RunTool = runTool
): { seconds: Map<number, string>; summary: string } {
  const measured = run(toolPath('ffmpeg'), [
    ...['-nostdin', '-i', file],
    ...['-vn', '-af', 'ebur128', '-f', 'null', '-']
  ])
  if (measured.status !== 0) {
    throw new Error(`ffmpeg measured nothing in ${file}: ${measured.stderr}`)
  }
  const seconds = new Map<number, string>()
  eachOutputLine(measured, 'stderr', line => {
    const match = /t:\s*([\d.]+)\s+TARGET:.*?M:\s*(-?[\d.]+|-inf)/.exec(line)
    if (match == null) return
    const second = Math.floor(Number(match[1]))
    if (!seconds.has(second)) seconds.set(second, match[2])
  })
  // The summary closes the output, so a tail kept over the cap holds it.
  const summary = /Summary:[\s\S]*$/.exec(measured.stderr)?.[0] ?? ''
  return { seconds, summary: summary.trim() }
}

/**
 * A sound file's first `seconds` (the whole of it with null), as 64 kb/s
 * mono MP3 at 24 kHz, in `out`.
 */
export function clipAudio(
  input: string,
  out: string,
  seconds: number | null,
  run: RunTool = runTool
): void {
  const made = run(toolPath('ffmpeg'), [
    ...['-nostdin', '-loglevel', 'error', '-i', input],
    ...(seconds == null ? [] : ['-t', seconds.toFixed(2)]),
    ...['-c:a', 'libmp3lame', '-b:a', '64k', '-ar', '24000', '-ac', '1'],
    ...['-y', out]
  ])
  if (made.status !== 0) throw new Error(`FFmpeg cut nothing: ${made.stderr}`)
}

/**
 * Sound files one after another in `out`, as they are (FFmpeg's concat,
 * copying). The list is written under `scratch` and removed after.
 */
export function joinAudio(
  files: string[],
  out: string,
  scratch: string,
  run: RunTool = runTool
): void {
  if (files.length === 0) throw new Error('No sound to join')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'join-'))
  const list = join(dir, 'list.txt')
  try {
    writeFileSync(list, files.map(file => `file '${file}'`).join('\n'))
    const joined = run(toolPath('ffmpeg'), [
      ...['-nostdin', '-loglevel', 'error', '-f', 'concat', '-safe', '0'],
      ...['-i', list, '-c', 'copy', '-y', out]
    ])
    if (joined.status !== 0) {
      throw new Error(`FFmpeg joined nothing: ${joined.stderr}`)
    }
  } finally {
    unlinkSync(list)
    rmdirSync(dir)
  }
}

/**
 * A picture or sound check that failed, reading the player: what turns a run
 * red at the `video` layer (`detectRow.ts`). A plain timeout is never one.
 */
export class VideoCheckError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VideoCheckError'
  }
}

/** Whether `error` is a `VideoCheckError`, from this module or another copy of it. */
export function isVideoCheckError(error: unknown): boolean {
  return (
    error instanceof VideoCheckError ||
    (error instanceof Error && error.name === 'VideoCheckError')
  )
}

/** A `<video>` element's progress, as `MEDIA_COUNTERS_SCRIPT` reads it. */
export interface MediaCounters {
  /** `getVideoPlaybackQuality().totalVideoFrames`. */
  frames: number
  /** `webkitAudioDecodedByteCount`. */
  audioBytes: number
  currentTime: number
  paused: boolean
  muted: boolean
}

/**
 * A page script answering the `MediaCounters` of the page's `<video>` that
 * `selector` names (its first `<video>` by default), or null with none.
 */
/**
 * What a character that could end a string literal, or the script it sits
 * in, becomes inside one.
 */
const UNSAFE_IN_SCRIPT: Record<string, string> = {
  '<': '\\u003C',
  '>': '\\u003E',
  '\b': '\\b',
  '\f': '\\f',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\0': '\\0',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029'
}

/**
 * `value` as a JavaScript string literal safe to splice into a page script:
 * `JSON.stringify`, then every character that could still end the literal or
 * the script around it escaped.
 */
export const scriptString = (value: string): string =>
  JSON.stringify(value).replace(
    /[<>\b\f\n\r\t\0\u2028\u2029]/g,
    char => UNSAFE_IN_SCRIPT[char]
  )

export const mediaCountersScript = (selector = 'video'): string => `(() => {
  const video = document.querySelector(${scriptString(selector)})
  if (video == null) return null
  const quality = video.getVideoPlaybackQuality?.()
  return {
    frames: quality?.totalVideoFrames ?? 0,
    audioBytes: video.webkitAudioDecodedByteCount ?? 0,
    currentTime: video.currentTime,
    paused: video.paused,
    muted: video.muted
  }
})()`

/** `mediaCountersScript` of the page's first `<video>`. */
export const MEDIA_COUNTERS_SCRIPT = mediaCountersScript()

/**
 * Whether a counter stood still from `before` to `after`. One that went down
 * was reset (the player reloaded its element, as a recovery does) and is not
 * judged: two readings cannot tell a reload with no frame yet from a stall.
 */
const stood = (before: number, after: number): boolean => after === before

/**
 * How far a counter moved over consecutive readings: each rise, and after a
 * reset (the counter went down, the element reloaded) its count from 0.
 */
function moved(
  rows: readonly MediaCounters[],
  key: 'frames' | 'audioBytes'
): number {
  let sum = 0
  for (let i = 1; i < rows.length; i++) {
    const before = rows[i - 1][key]
    const after = rows[i][key]
    sum += after < before ? after : after - before
  }
  return sum
}

/** `mediaProblems` over every reading between two, a reset restarting the count. */
function readingProblems(
  rows: readonly MediaCounters[],
  expectAudio: boolean
): string[] {
  const problems: string[] = []
  if (moved(rows, 'frames') <= 0) problems.push('frozen')
  if (expectAudio && moved(rows, 'audioBytes') <= 0)
    problems.push('no audio decoded')
  return problems
}

/**
 * What is wrong between two readings of a playing element: `frozen` when no
 * frame was decoded, `no audio decoded` when sound was expected and the
 * decoded audio did not grow. A paused element has no problem, and neither
 * has a counter that went down (a reload of the element).
 */
export function mediaProblems(
  before: MediaCounters,
  after: MediaCounters,
  options: { expectAudio?: boolean } = {}
): string[] {
  if (after.paused) return []
  const problems: string[] = []
  if (stood(before.frames, after.frames)) problems.push('frozen')
  if (
    options.expectAudio === true &&
    stood(before.audioBytes, after.audioBytes)
  )
    problems.push('no audio decoded')
  return problems
}

/** Throws a `VideoCheckError` naming `what` and the problems, when there are any. */
export function videoCheck(problems: string[], what: string): void {
  if (problems.length > 0)
    throw new VideoCheckError(`${what}: ${problems.join(', ')}`)
}

/** A `<video>` element's start, as `PICTURE_STATE_SCRIPT` reads it. */
export interface PictureState {
  readyState: number
  videoWidth: number
  networkState: number
  /** Seconds buffered, over every range. */
  buffered: number
  /**
   * Whether a media playlist (`index.m3u8`, `video.m3u8`) answered the page
   * 200, from its resource timing: the player had its media, though no
   * segment came.
   */
  playlist?: boolean
}

/**
 * A page script answering the `PictureState` of the page's `<video>` that
 * `selector` names (its first `<video>` by default), or null with none.
 */
export const pictureStateScript = (selector = 'video'): string => `(() => {
  const video = document.querySelector(${scriptString(selector)})
  if (video == null) return null
  let buffered = 0
  for (let i = 0; i < video.buffered.length; i++)
    buffered += video.buffered.end(i) - video.buffered.start(i)
  return {
    readyState: video.readyState,
    videoWidth: video.videoWidth,
    networkState: video.networkState,
    buffered,
    playlist: performance.getEntriesByType('resource').some(entry =>
      /\\/(index|video)\\.m3u8$/.test(new URL(entry.name).pathname) &&
      entry.responseStatus === 200)
  }
})()`

/** `pictureStateScript` of the page's first `<video>`. */
export const PICTURE_STATE_SCRIPT = pictureStateScript()

/** The clock the waits poll on; tests pass their own. */
export interface WaitClock {
  now: () => number
  sleep: (ms: number) => Promise<void>
}

const REAL_CLOCK: WaitClock = {
  now: () => Date.now(),
  sleep: async ms => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
}

/** How often the waits read the page. */
export const MEDIA_POLL_MS = 500

/** `HTMLMediaElement.HAVE_METADATA`: the element has read its media's metadata. */
const HAVE_METADATA = 1

/**
 * Whether the player had its media: some of it buffered, its metadata read,
 * or a media playlist answered 200 (hls.js appends the init segment only
 * with the first fragment, so a player whose every fragment is held reads
 * nothing buffered). A source alone is not (hls.js gives the element a
 * `blob:` source before it asks for a playlist, and `NETWORK_NO_SOURCE` has
 * one that failed), nor is a playlist refused.
 */
const mediaArrived = (state: PictureState): boolean =>
  state.buffered > 0 ||
  state.readyState >= HAVE_METADATA ||
  state.playlist === true

/**
 * Waits for the picture to start (`readyState >= 2` with a width). On timeout
 * an element that media reached (some of it buffered, its metadata read, or
 * a media playlist answered) throws `VideoCheckError` (`picture never started`, with its last
 * readings); no element, or one no media reached (a playlist refused, a
 * source that never loaded), throws an ordinary `Error`: a page whose player
 * never got its media is not a picture failure.
 */
export async function untilPicture(
  what: string,
  read: () => Promise<PictureState | null>,
  ms: number,
  clock: WaitClock = REAL_CLOCK
): Promise<PictureState> {
  const start = clock.now()
  let last: PictureState | null = null
  let hadMedia = false
  for (;;) {
    last = await read()
    if (last != null && mediaArrived(last)) hadMedia = true
    if (last != null && last.readyState >= 2 && last.videoWidth > 0) return last
    if (clock.now() - start >= ms) break
    await clock.sleep(MEDIA_POLL_MS)
  }
  if (hadMedia)
    throw new VideoCheckError(
      `${what}: picture never started in ${ms}ms (last readings ${JSON.stringify(last)})`
    )
  throw new Error(
    `${what}: no picture in ${ms}ms: ${last == null ? 'no video element' : 'no media reached the element'}`
  )
}

export interface PlayedOptions {
  /** How far `currentTime` must advance. */
  seconds: number
  /** How long the check must span, at least. */
  spanMs: number
  /** The playlist's target duration: frames stopping this long is `frozen`. */
  targetMs: number
  expectAudio?: boolean
  /** The timeout, 30 s by default, at least `spanMs + 2 × targetMs`. */
  ms?: number
}

/**
 * Waits for a started picture to play `seconds` over at least `spanMs`, then
 * checks the whole wait, summing what the counters moved between every two
 * readings (a counter that went down, the element reloaded, counts again
 * from 0). Frames that move nothing for `targetMs` while not paused throw
 * `VideoCheckError` (`frozen`) at once: a window with a paused reading in it
 * is not judged. On timeout the last full window is checked first, so a
 * stalled picture is a `VideoCheckError`; only when it finds no problem (a
 * paused element, or a clock that stands while frames decode) is it an
 * ordinary `Error`.
 */
export async function untilPlayed(
  what: string,
  read: () => Promise<MediaCounters>,
  options: PlayedOptions,
  clock: WaitClock = REAL_CLOCK
): Promise<MediaCounters> {
  const { seconds, spanMs, targetMs, expectAudio = false } = options
  const ms = options.ms ?? 30_000
  if (ms < spanMs + 2 * targetMs)
    throw new Error(
      `${what}: a ${ms}ms timeout is under spanMs + 2 × targetMs (${spanMs + 2 * targetMs}ms)`
    )
  const start = clock.now()
  const first = await read()
  const readings: Array<{ at: number; counters: MediaCounters }> = [
    { at: start, counters: first }
  ]
  /** The latest reading at least `targetMs` before `at`. */
  const windowStart = (at: number): MediaCounters | undefined =>
    readings.findLast(row => row.at <= at - targetMs)?.counters
  /** The readings from `from` on. */
  const since = (from: MediaCounters): MediaCounters[] =>
    readings
      .slice(readings.findIndex(row => row.counters === from))
      .map(row => row.counters)
  /** Whether any reading from `from` on was paused: playing for less than the window. */
  const pausedSince = (from: MediaCounters): boolean =>
    since(from).some(row => row.paused)
  let last = first
  while (clock.now() - start < ms) {
    await clock.sleep(MEDIA_POLL_MS)
    last = await read()
    const at = clock.now()
    readings.push({ at, counters: last })
    const from = windowStart(at)
    if (from != null && !pausedSince(from) && moved(since(from), 'frames') <= 0)
      throw new VideoCheckError(
        `${what}: frozen for ${targetMs}ms (from ${JSON.stringify(from)} to ${JSON.stringify(last)})`
      )
    if (
      last.currentTime - first.currentTime >= seconds &&
      at - start >= spanMs
    ) {
      if (!last.paused)
        videoCheck(readingProblems(since(first), expectAudio), what)
      return last
    }
  }
  const from = windowStart(clock.now()) ?? first
  if (!pausedSince(from))
    videoCheck(readingProblems(since(from), expectAudio), what)
  throw new Error(
    `${what}: played ${(last.currentTime - first.currentTime).toFixed(1)}s of ${seconds}s in ${ms}ms (paused: ${last.paused})`
  )
}
