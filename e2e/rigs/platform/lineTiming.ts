import { BlockedError, HarnessError } from '../../core/result'
import { toolPath } from '../../core/tools'
import {
  eachGrayFrame,
  eachOutputLine,
  frameTimes,
  type GrayFrame,
  makeRunTool,
  recordMeasured,
  type RunTool,
  videoSize
} from '../../core/video'
import {
  LINE_BAND,
  offlineLineLit,
  type OfflinePhone,
  pauseMs,
  type Rect
} from './offlineScreens'
import { crop, inFrame, LEAD_MS } from './swapTiming'
import {
  type FilmShot,
  type LineFilm,
  type PitchTimes,
  STALL_ABSENT_MS,
  STALL_SHOWN_MS,
  stallDeadline,
  type StallVerdict
} from './timing'

/**
 * The stalled pitch, recorded: Mason records the phone's screen from before
 * the link stalls to three seconds past the offline line's late limit, and
 * the recording's frames say when the line appears (`stallDeadline`). Only two
 * screenshots read the phone in between: one as soon as the line may show, for
 * a recording that draws nothing just before it, and one at the end, which
 * tells a line that never came from one the recording lost. A recording that
 * proves too little is the harness's fault: `provenLine` throws a
 * `HarnessError`.
 */

/** How long past the late limit the recording runs. */
const TAIL_MS = 3000

/** A gray at or under this is not the line's: its fill, #FFD34D, is about 209. */
const LINE_GRAY = 180

/** The share of `LINE_BAND` as bright as the line's fill. */
export function lineShare(frame: GrayFrame): number {
  const { width, height, data } = frame
  const bottom = Math.floor(height * LINE_BAND.bottom)
  const right = width * LINE_BAND.right
  let lit = 0
  let total = 0
  for (let y = Math.floor(height * LINE_BAND.top); y < bottom; y += 2)
    for (let x = Math.floor(width * LINE_BAND.left); x < right; x += 2) {
      total++
      if (data[y * width + x] > LINE_GRAY) lit++
    }
  return total === 0 ? 0 : lit / total
}

/**
 * When a recording's last packet begins, picture or sound, in seconds: the
 * recording was still running then. Its length is not used, as it can run
 * past the recording's real end: Mason writes the last picture as long as the
 * gap before it, up to a second, and ffprobe's length of such a file counts
 * the sound's late start twice. Undefined when ffprobe lists no packet's time.
 */
export function lastPacketSeconds(
  file: string,
  run: RunTool = makeRunTool()
): number | undefined {
  const probe = run(toolPath('ffprobe'), [
    ...['-v', 'error', '-show_entries', 'packet=pts_time'],
    ...['-of', 'csv=p=0', file]
  ])
  if (probe.status !== 0)
    throw new Error(`ffprobe could not read ${file}: ${probe.stderr}`)
  let last: number | undefined
  eachOutputLine(probe, 'stdout', line => {
    // A packet with side data ends its line in a comma; one with no time
    // reads N/A, and Number('') is 0.
    const time = line.split(',')[0].trim()
    const seconds = time === '' ? NaN : Number(time)
    if (Number.isFinite(seconds)) last = Math.max(last ?? seconds, seconds)
  })
  return last
}

/** What a recording's own frames give of a `LineFilm`. */
export type LineRead = Pick<
  LineFilm,
  'ptsSeconds' | 'lit' | 'card' | 'endSeconds'
>

/** Reads a recording's frames; `card` is the undo card, in screen points. */
export async function readLine(
  file: string,
  card: Rect,
  screenWidth: number
): Promise<LineRead> {
  const ptsSeconds = frameTimes(file)
  const endSeconds = lastPacketSeconds(file)
  const size = videoSize(file)
  const place = inFrame(card, size.width / screenWidth, size)
  const lit: number[] = []
  const crops: Uint8Array[] = []
  await eachGrayFrame(file, size, frame => {
    lit.push(lineShare(frame))
    crops.push(crop(frame, place))
  })
  return {
    ptsSeconds,
    lit,
    card: crops,
    ...(endSeconds == null ? {} : { endSeconds })
  }
}

export interface RecordedLine {
  verdict: StallVerdict
  at: PitchTimes
  file: string
  /** How many frames the recording has. */
  frames: number
  endSeconds?: number
  earlyShot: FilmShot
  endShot: FilmShot
  /** How long the recording's start, and its stop, took to be answered. */
  startTookMs: number
  stopTookMs: number
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Records the screen as `<name>.mp4` while `act` stalls the link and throws
 * the pitch, until the line must long have shown, and reads the recording
 * for the line. `card` is the undo card's bounds, read before. An error
 * from `act` is passed on as it is, and the first error of the recorded steps
 * also when the stop then fails. A recording that does not start is the
 * harness's fault: nothing was stalled or pitched yet.
 */
export async function recordedLine(
  phone: Pick<OfflinePhone, 'ctx' | 'm' | 'png' | 'screen'>,
  name: string,
  card: Rect,
  act: () => Promise<PitchTimes>,
  {
    read = readLine,
    pause = pauseMs
  }: { read?: typeof readLine; pause?: (ms: number) => Promise<void> } = {}
): Promise<RecordedLine> {
  const until = async (atMs: number): Promise<void> => {
    // A timer may fire a millisecond before its time.
    while (Date.now() < atMs) await pause(atMs - Date.now())
  }
  const shoot = async (which: string): Promise<FilmShot> => {
    const askedAtMs = Date.now()
    try {
      const png = await phone.png()
      const tookMs = Date.now() - askedAtMs
      return { askedAtMs, tookMs, lit: offlineLineLit(png) }
    } catch (error) {
      throw new HarnessError(
        `no ${which} screenshot in the recording ${name}: ${reasonOf(error)}`
      )
    }
  }
  let acted:
    { at: PitchTimes; earlyShot: FilmShot; endShot: FilmShot } | undefined
  let stopAskedAtMs = 0
  const steps = async (): Promise<void> => {
    await pause(LEAD_MS)
    const at = await act()
    await until(at.stalledAtMs + STALL_ABSENT_MS)
    const earlyShot = await shoot('early')
    await until(at.pitchedAtMs + STALL_SHOWN_MS + TAIL_MS)
    acted = { at, earlyShot, endShot: await shoot('last') }
    stopAskedAtMs = Date.now()
  }
  let started = false
  let failure: Error | undefined
  const startAskedAtMs = Date.now()
  const recorded = await recordMeasured(
    phone.m,
    phone.ctx.runDir,
    name,
    async () => {
      started = true
      try {
        await steps()
      } catch (error) {
        failure = error instanceof Error ? error : new Error(reasonOf(error))
        throw failure
      }
    }
  ).catch((error: unknown) => {
    // The stop of a recording whose steps failed may fail too, and its error
    // would stand in for theirs.
    if (failure != null) throw failure
    if (started || error instanceof BlockedError) throw error
    throw new HarnessError(
      `the recording ${name} did not start: ${reasonOf(error)}`
    )
  })
  if (acted == null) throw new HarnessError(`the recording ${name} ran nothing`)
  const { at, earlyShot, endShot } = acted
  const { file, startedAtMs, stoppedAtMs } = recorded
  let frames: LineRead
  try {
    frames = await read(file, card, phone.screen.width)
  } catch (error) {
    throw new HarnessError(
      `the recording ${file} could not be read: ${reasonOf(error)}`
    )
  }
  return {
    verdict: stallDeadline(
      { ...frames, startAskedAtMs, stoppedAtMs, endShot, earlyShot },
      at
    ),
    at,
    file,
    frames: frames.ptsSeconds.length,
    ...(frames.endSeconds == null ? {} : { endSeconds: frames.endSeconds }),
    earlyShot,
    endShot,
    startTookMs: startedAtMs - startAskedAtMs,
    stopTookMs: stoppedAtMs - stopAskedAtMs
  }
}

/** What a run keeps of its recording, whatever it proves. */
export function lineReport(read: RecordedLine): string {
  const { verdict, at, earlyShot, endShot } = read
  return [
    verdict.detail,
    `absent early: ${verdict.absentEarly ?? 'unproven'}; shown in time: ${verdict.shownInTime ?? 'unproven'}${verdict.unproven == null ? '' : `; ${verdict.unproven}`}`,
    `the recording: ${read.frames} frames, its last picture or sound at ${read.endSeconds ?? 'unknown'} s; its start took ${read.startTookMs} ms to answer, its stop ${read.stopTookMs} ms`,
    `the tap was sent ${at.tappedAtMs - at.stalledAtMs} ms after the stall and answered ${at.pitchedAtMs - at.tappedAtMs} ms later`,
    `the early screenshot: asked for ${earlyShot.askedAtMs - at.stalledAtMs} ms after the stall, took ${earlyShot.tookMs} ms, ${earlyShot.lit.toFixed(2)} lit`,
    `the screenshot at the end: asked for ${endShot.askedAtMs - at.pitchedAtMs} ms after the pitch, took ${endShot.tookMs} ms, ${endShot.lit.toFixed(2)} lit`,
    ''
  ].join('\n')
}

/**
 * The verdict, when the recording proves both limits or proves one broken.
 * Otherwise the run proves nothing, and that is the harness's fault.
 */
export function provenLine(read: RecordedLine): StallVerdict {
  const { verdict } = read
  if (verdict.absentEarly === false || verdict.shownInTime === false)
    return verdict
  if (verdict.absentEarly == null || verdict.shownInTime == null)
    throw new HarnessError(`${verdict.unproven}: ${verdict.detail}`)
  return verdict
}

/** One limit a run is checked against: whether it holds, and its message. */
export interface LimitCheck {
  holds?: boolean
  what: string
}

/**
 * The limits a run is checked against, in order: both, or, when the recording
 * proves one broken, only what is broken. One merely unproven beside it is
 * not what the run fails on.
 */
export function limitChecks(verdict: StallVerdict): LimitCheck[] {
  const { absentEarly, shownInTime, detail } = verdict
  const both: LimitCheck[] = [
    {
      holds: absentEarly,
      what: `scoring's offline line is absent until 9 s after the stall: ${detail}`
    },
    { holds: shownInTime, what: `it shows by 13 s after the pitch: ${detail}` }
  ]
  const broken = both.filter(check => check.holds === false)
  return broken.length > 0 ? broken : both
}
