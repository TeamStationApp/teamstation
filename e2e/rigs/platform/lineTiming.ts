import { HarnessError } from '../../core/result'
import {
  eachGrayFrame,
  frameTimes,
  type GrayFrame,
  recordingSeconds,
  recordMeasured,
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
  type LineFilm,
  type PitchTimes,
  STALL_SHOWN_MS,
  stallDeadline,
  type StallVerdict
} from './timing'

/**
 * The stalled pitch, recorded: Mason records the phone's screen from before
 * the link stalls to three seconds past the offline line's late limit, and
 * the recording's frames say when the line appears (`stallDeadline`). Nothing
 * reads the phone in between but one screenshot at the end, which tells a
 * line that never came from one the recording lost. A recording that proves
 * too little is the harness's fault: `provenLine` throws a `HarnessError`.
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
  const endSeconds = recordingSeconds(file)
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
  endShot: LineFilm['endShot']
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
 * from `act` is passed on as it is.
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
  let acted: { at: PitchTimes; endShot: LineFilm['endShot'] } | undefined
  let stopAskedAtMs = 0
  const startAskedAtMs = Date.now()
  const recorded = await recordMeasured(
    phone.m,
    phone.ctx.runDir,
    name,
    async () => {
      await pause(LEAD_MS)
      const at = await act()
      await pause(
        Math.max(0, at.pitchedAtMs + STALL_SHOWN_MS + TAIL_MS - Date.now())
      )
      const askedAtMs = Date.now()
      try {
        acted = {
          at,
          endShot: { askedAtMs, lit: offlineLineLit(await phone.png()) }
        }
      } catch (error) {
        throw new HarnessError(
          `no screenshot at the end of the recording ${name}: ${reasonOf(error)}`
        )
      }
      stopAskedAtMs = Date.now()
    }
  )
  if (acted == null) throw new HarnessError(`the recording ${name} ran nothing`)
  const { at, endShot } = acted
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
    verdict: stallDeadline({ ...frames, stoppedAtMs, endShot }, at),
    at,
    file,
    frames: frames.ptsSeconds.length,
    ...(frames.endSeconds == null ? {} : { endSeconds: frames.endSeconds }),
    endShot,
    startTookMs: startedAtMs - startAskedAtMs,
    stopTookMs: stoppedAtMs - stopAskedAtMs
  }
}

/** What a run keeps of its recording, whatever it proves. */
export function lineReport(read: RecordedLine): string {
  const { verdict, at, endShot } = read
  return [
    verdict.detail,
    `absent early: ${verdict.absentEarly ?? 'unproven'}; shown in time: ${verdict.shownInTime ?? 'unproven'}${verdict.unproven == null ? '' : `; ${verdict.unproven}`}`,
    `the recording: ${read.frames} frames, ${read.endSeconds ?? 'unknown'} s; its start took ${read.startTookMs} ms to answer, its stop ${read.stopTookMs} ms`,
    `the tap was sent ${at.tappedAtMs - at.stalledAtMs} ms after the stall and answered ${at.pitchedAtMs - at.tappedAtMs} ms later`,
    `the screenshot at the end: asked for ${endShot.askedAtMs - at.pitchedAtMs} ms after the pitch, ${endShot.lit.toFixed(2)} lit`,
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
