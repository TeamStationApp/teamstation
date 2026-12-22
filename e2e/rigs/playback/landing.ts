import {
  liveEdgeSec,
  type Readout,
  READOUT_REFRESH_MS,
  STALE_MS
} from './readout'

/**
 * The stack's `live.segmentSeconds`: the step by which a live playlist's
 * seekable end, and so the readout's `end`, grows.
 */
export const LIVE_SEGMENT_SEC = 4

/** What a live scrub's tolerance is made of, in seconds. */
export interface LandingTerms {
  /** One point of the drag along the track. */
  trackSec: number
  /** The live edge's segment step and the edge's age, scaled by the fraction. */
  edgeSec: number
  /** The readout's age and the span in which the start is uncertain. */
  readSec: number
  /**
   * The play window's clock shortfall (`playShortfallSec`): the landing is
   * read from the window's last snapshot, carried back at 1 s/s, so every
   * second the clock lost while playing lowers it by a second.
   */
  windowSec: number
}

/** A scrub step's landing, as the report's landing table shows it. */
export interface LandingEvidence {
  wantSec: number
  gotSec: number | null
  toleranceSec: number
  terms: LandingTerms
  /** How far from the release the snapshot the edge was read from was. */
  edgeAgeMs: number
}

export interface LiveLandingInput {
  /** Where along the track the drag was let go, 0 to 1. */
  fraction: number
  trackWidthPt: number
  snapshots: readonly Readout[]
  releaseAtMs: number
  /** `readoutStart`'s span: the last read that said held, the first that said playing. */
  heldUntilMs: number
  playingByMs: number | null
  /** When the play began (the release plus the step's start), in ms. */
  playFromMs: number
}

export type LiveLanding =
  | {
      wantSec: number
      toleranceSec: number
      terms: LandingTerms
      edgeAgeMs: number
    }
  | { reason: string }

/** The snapshot nearest `atMs` that gives a live edge, with that edge. */
function nearestEdge(
  snapshots: readonly Readout[],
  atMs: number
): { snapshot: Readout; edge: number } | null {
  let nearest: { snapshot: Readout; edge: number } | null = null
  for (const snapshot of snapshots) {
    const edge = liveEdgeSec(snapshot)
    if (edge == null) continue
    if (
      nearest == null ||
      Math.abs(snapshot.atMs - atMs) < Math.abs(nearest.snapshot.atMs - atMs)
    )
      nearest = { snapshot, edge }
  }
  return nearest
}

/**
 * How many seconds the take's clock fell behind the time that passed while
 * playing: between the first snapshot whose clock says playing (not held)
 * and the last snapshot with a clock (the one the landing is read from),
 * the time between them less the clock's advance. The window starts at the
 * first snapshot at or after `fromMs`. A read whose clock is ahead of the
 * last one's is the scrub's old place (a backward scrub), never playback,
 * since playing never moves the clock back: it is skipped. As
 * `judgeReadout` does after a seek, the window's first `STALE_MS` is
 * skipped too while a later read is left to start from. Never below 0; 0
 * with no such pair.
 */
export function playShortfallSec(
  snapshots: readonly Readout[],
  fromMs: number
): number {
  const opened = snapshots.find(s => s.atMs >= fromMs)
  const last = snapshots.findLast(s => s.clock != null)
  if (opened == null || last?.clock == null) return 0
  const lastClockSec = last.clock.clockSec
  const playing = snapshots.filter(
    s =>
      s.clock != null &&
      !s.clock.held &&
      s.atMs >= opened.atMs &&
      s.atMs < last.atMs &&
      s.clock.clockSec <= lastClockSec
  )
  const first =
    playing.find(s => s.atMs >= opened.atMs + STALE_MS) ?? playing[0]
  if (first?.clock == null) return 0
  const passed = (last.atMs - first.atMs) / 1000
  return Math.max(0, passed - (lastClockSec - first.clock.clockSec))
}

/**
 * A live scrub's landing for a step, or `null` when the step measures none:
 * filmed with no readout read (a browser's tree is not read while the phone
 * films) and no clock to say where it landed (`gotSec`), there is no live
 * edge to want and nothing to judge against it. Such a step is noted "not
 * measured", never failed for an edge it never read.
 */
export function stepLiveLanding(
  input: LiveLandingInput,
  step: { filming: boolean; gotSec: number | null }
): LiveLanding | null {
  if (step.filming && step.gotSec == null) return null
  return liveLanding(input)
}

/**
 * Where a scrub on a live take should land, and how close it must: the
 * bar's total at the release is the live edge of the snapshot nearest it
 * (`liveEdgeSec`), with the few seconds between them taken off, never a
 * total modelled over minutes. The tolerance is what the live bar can
 * resolve: one point of the track, the edge's segment step and age scaled
 * by the fraction, the readout's age and start span, and the seconds the
 * clock lost while playing; never under 1 s.
 */
export function liveLanding(input: LiveLandingInput): LiveLanding {
  const { fraction, trackWidthPt, releaseAtMs, heldUntilMs, playingByMs } =
    input
  const nearest = nearestEdge(input.snapshots, releaseAtMs)
  if (nearest == null)
    return { reason: "the live bar's total could not be read from the readout" }
  const edgeAgeMs = Math.abs(nearest.snapshot.atMs - releaseAtMs)
  const total = nearest.edge - (nearest.snapshot.atMs - releaseAtMs) / 1000
  const terms: LandingTerms = {
    trackSec: total / trackWidthPt,
    edgeSec: fraction * (LIVE_SEGMENT_SEC + edgeAgeMs / 1000),
    readSec:
      READOUT_REFRESH_MS / 1000 +
      (playingByMs == null ? 0 : Math.max(0, playingByMs - heldUntilMs) / 1000),
    windowSec: playShortfallSec(input.snapshots, input.playFromMs)
  }
  return {
    wantSec: fraction * total,
    toleranceSec: Math.max(
      1,
      terms.trackSec + terms.edgeSec + terms.readSec + terms.windowSec
    ),
    terms,
    edgeAgeMs
  }
}

/**
 * How far apart the bar's total and the readout's live edge may be and
 * still be the same take: the bar's label's 1 s, one segment, the
 * readout's age.
 */
export const BAR_EDGE_AGREE_SEC =
  1 + LIVE_SEGMENT_SEC + READOUT_REFRESH_MS / 1000

/**
 * The note that checks the bar's total, read at `totalReadAt`, against the
 * readout's edge of the snapshot nearest that read, grown by the seconds
 * between them. It never fails a step: it says whether the two agree.
 */
export function barEdgeNote(input: {
  totalSec: number
  from: string
  totalReadAt: number
  snapshots: readonly Readout[]
}): string {
  const bar = `bar ${input.totalSec.toFixed(1)} s from ${input.from}`
  const nearest = nearestEdge(input.snapshots, input.totalReadAt)
  if (nearest == null) return `${bar}; no readout edge to check it against`
  const edgeAtBar =
    nearest.edge + (input.totalReadAt - nearest.snapshot.atMs) / 1000
  const apart = Math.abs(input.totalSec - edgeAtBar)
  return `${bar}; readout edge ${edgeAtBar.toFixed(1)} s (snapshot ${((input.totalReadAt - nearest.snapshot.atMs) / 1000).toFixed(1)} s before the bar read); apart ${apart.toFixed(1)} s${apart <= BAR_EDGE_AGREE_SEC ? '' : ` (more than ${BAR_EDGE_AGREE_SEC.toFixed(1)} s)`}`
}
