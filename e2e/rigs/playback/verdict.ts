import {
  COUNTER_RULES,
  type CounterReading,
  type CounterVerdict
} from './counter'
import { MOTION_RULES, type MotionVerdict } from './motion'
import type { ReadoutVerdict } from './readout'

/** Which content a run plays: the test pattern, it with the real game's structure, or the real game. */
export type Content = 'tp' | 'tp+' | 'real'

export interface StepRules {
  /** Pictures must move within this long of the action's release. */
  startBudgetMs: number
  /**
   * The share of its frames a player may drop over a step before the picture
   * is a stutter: it lags the clock, then jumps to catch up.
   */
  maxDroppedShare: number
  /** How long a step watches the picture play after its start. */
  playMs: number
}

export const STEP_RULES: StepRules = {
  startBudgetMs: 4000,
  maxDroppedShare: 0.05,
  playMs: 10_000
}

/** What one tile's detectors said about a step. */
export interface TileEvidence {
  tile: string
  /** Screenshot comparison; always present. */
  motion: MotionVerdict
  /** The burned-in counter; test pattern only. */
  counter?: CounterVerdict
  /** What the counter read in each picture, for whoever checks a verdict. */
  readings?: CounterReading[]
  /** The same readings with every misread turned unread (`cleanReadings`). */
  cleaned?: CounterReading[]
  /**
   * The angle the tile should show, and which angles the pictures' burned-in
   * names showed (test pattern only): a picture that moves is no proof the
   * chosen angle arrived, as the last angle plays on until it does.
   */
  angle?: { want: string; seen: Array<string | null> }
}

export interface StepEvidence {
  step: string
  content: Content
  tiles: TileEvidence[]
  /** The player's readout over the play window, when `?debug=1` is on. */
  readout?: ReadoutVerdict
  /** The webcam's crop of this phone over the same window (MEASURED). */
  webcam?: MotionVerdict
  /**
   * When the player itself first said it was playing and not held, in ms
   * after the release; null when it never did. A picture that changes while
   * the grid holds is a picture arriving, not playback, so the start is the
   * later of this and the screenshots' start.
   */
  readoutStartMs?: number | null
  /** Where a scrub should have landed and where the player says it did. */
  landing?: { wantSec: number; gotSec: number | null; toleranceSec: number }
  /** The browser's own count of each tile's frames over the step, dropped and all. */
  frames?: Array<{ tile: string; dropped: number; total: number }>
  /**
   * Each tile whose play reached the take's end before the step's last
   * picture (`endsWithinReadings`): the player should stop there, and why
   * it did not (`stoppedAtEnd`), or null when it did.
   */
  takeEnds?: Array<{ tile: string; problem: string | null }>
  /**
   * A filmed step: how much later than they are dated its pictures may
   * have been taken (`filmStart`'s `spreadMs`). They are dated as early as
   * the recording allows, so a start is late when it is late as dated, and
   * not measured when it is in time as dated but this much later is not.
   */
  filmSpreadMs?: number
}

export interface StepVerdict {
  step: string
  /** Every detector measured the step and none failed it. */
  pass: boolean
  /** The slowest tile's start, in ms after the release; null when one never started. */
  startMs: number | null
  reasons: string[]
  /** Findings from detectors that did not decide the verdict on their own. */
  notes: string[]
  /**
   * Why the step could not be measured: the pictures came too few or too far
   * apart to see whether it started in time. Such a step is not a pass and
   * not an app failure; when nothing else failed it, the scenario is blocked
   * (`scenarioOutcome`). Absent or empty when every start was measured.
   */
  unmeasured?: string[]
  /**
   * What could not see, when the step was not measured: the screenshots
   * (too few or too far apart), or, for a filmed step, the recording's
   * timing alone (`filmSpreadMs`). Absent when every start was measured.
   */
  unmeasuredBy?: UnmeasuredCause
}

/** The instrument an unmeasured step could not see with. */
export type UnmeasuredCause = 'screenshots' | 'recording'

/** "screenshots took 6.8 s": the longest of `gaps`. */
function took(gaps: ReadonlyArray<{ tookMs: number }>): string {
  const longest = Math.max(...gaps.map(gap => gap.tookMs))
  return `screenshots took ${(longest / 1000).toFixed(1)} s`
}

/**
 * Whether the pictures could see a tile's start. A start found late could
 * have fallen inside a gap wider than the motion rules' `freezeMs × 4` that
 * opened inside the start budget and ended at the picture where the start
 * was found: then it is not measured. A start never found is not measured
 * only when fewer than `need` pictures (a start's run) came after the budget,
 * too few to see any start there, and the first of them changed from the
 * one before it (`movedMs`) or had none to be compared with; with enough,
 * or with that first one unchanged (`stillMs`), the picture never started.
 * Null when they could see, or the reason they could not.
 */
export function unseenStart(
  motion: MotionVerdict,
  rules: StepRules = STEP_RULES,
  need: number = MOTION_RULES.sustain + 1
): string | null {
  const coverage = motion.coverage
  if (coverage == null) return null
  const start = motion.startMs
  if (start != null && start <= rules.startBudgetMs) return null
  const inBudget = coverage.gaps.filter(
    gap => gap.afterMs < rules.startBudgetMs
  )
  if (start != null) {
    // A millisecond's slack: the start is rounded, the gap is not.
    const hiding = inBudget.filter(
      gap => gap.afterMs < start && start <= gap.afterMs + gap.tookMs + 1
    )
    return hiding.length > 0 ? `not measured: ${took(hiding)}` : null
  }
  const later = coverage.shotsMs.filter(
    atMs => atMs >= rules.startBudgetMs
  ).length
  if (later >= need) return null
  // The first picture at or after the budget, compared with the one before
  // it and unchanged: the player was still standing past the budget, with
  // no start for the pictures to have missed. One that changed may follow a
  // start inside the budget, and a lone one, with nothing to be compared
  // with, says nothing: both are not measured.
  const firstAfter = coverage.shotsMs.find(atMs => atMs >= rules.startBudgetMs)
  if (firstAfter != null && coverage.stillMs?.includes(firstAfter) === true)
    return null
  if (inBudget.length > 0) return `not measured: ${took(inBudget)}`
  if (coverage.tooFew) {
    return `not measured: only ${coverage.shots} screenshots after the release`
  }
  return `not measured: only ${later} screenshots after the ${(rules.startBudgetMs / 1000).toFixed(1)} s start budget`
}

/**
 * A scenario's steps sorted for its outcome: those that failed, by their
 * reasons, and those that could not be measured. Any failure fails the
 * scenario; with none, any unmeasured step makes it blocked — the rig could
 * not see, which is no pass and no fault of the app.
 */
export function scenarioOutcome(steps: readonly StepVerdict[]): {
  failed: string[]
  unmeasured: string[]
  /** The recording's timing when it alone left every unmeasured step unseen. */
  cause: UnmeasuredCause
} {
  const unseen = steps.filter(step => !step.pass && step.reasons.length === 0)
  return {
    failed: steps
      .filter(step => !step.pass && step.reasons.length > 0)
      .map(step => `${step.step}: ${step.reasons.join('; ')}`),
    unmeasured: unseen.map(
      step =>
        `${step.step}: ${(step.unmeasured ?? ['not measured']).join('; ')}`
    ),
    cause:
      unseen.length > 0 &&
      unseen.every(step => step.unmeasuredBy === 'recording')
        ? 'recording'
        : 'screenshots'
  }
}

/**
 * The Mason gap a step the screenshots could not see blocks on: they came
 * too few or too far apart (`unseenStart`, `sparseCounter`), Mason's
 * screenshot cadence on that platform, which the rig cannot see past, not
 * the app.
 */
export function screenshotCadenceGap(platform: 'ios' | 'android'): string {
  return `mason-gap:${platform}-screenshot-cadence`
}

/**
 * The Mason gap a filmed step blocks on when only the recording's timing
 * left its start unseen (`filmSpreadMs`): how late Mason's start and stop
 * of a recording answer, which dates its pictures only within that much.
 */
export function recordingTimingGap(platform: 'ios' | 'android'): string {
  return `mason-gap:${platform}-recording-timing`
}

/**
 * Why a scenario with no failed step but unmeasured ones is blocked: the
 * gap of what could not see (`scenarioOutcome`'s `cause`; the screenshots'
 * cadence wherever they had a part), then each unmeasured step.
 */
export function unmeasuredBlock(
  platform: 'ios' | 'android',
  unmeasured: readonly string[],
  cause: UnmeasuredCause = 'screenshots'
): string {
  const gap =
    cause === 'recording'
      ? recordingTimingGap(platform)
      : screenshotCadenceGap(platform)
  return `${gap}: ${unmeasured.join(' | ')}`
}

/**
 * A counter that read too few samples only because the screenshots came
 * seconds apart: gaps wider than the motion rules' `freezeMs × 4` opened in
 * the play window, from the start to `rules.playMs` after it, and left fewer
 * than `minReadable` pictures in it, too few to count — the rig not seeing,
 * not the picture failing to read. Its "only N readable" reason, and what
 * the step says instead; null when the window had pictures enough (then too
 * few readable samples is a failure: black, cropped or unreadable), or the
 * count was met.
 */
export function sparseCounter(
  counter: CounterVerdict,
  motion: MotionVerdict,
  rules: StepRules = STEP_RULES,
  minReadable: number = COUNTER_RULES.minReadable
): { reason: string; unmeasured: string } | null {
  const reason = `only ${counter.readable} readable counter samples`
  const start = motion.startMs
  const coverage = motion.coverage
  if (!counter.reasons.includes(reason) || start == null || coverage == null)
    return null
  const end = start + rules.playMs
  const gaps = coverage.gaps.filter(
    gap => gap.afterMs < end && gap.afterMs + gap.tookMs > start
  )
  const taken = coverage.shotsMs.filter(
    atMs => atMs >= start && atMs <= end
  ).length
  if (gaps.length === 0 || taken >= minReadable) return null
  return {
    reason,
    unmeasured: `not measured: ${reason}, ${took(gaps)}`
  }
}

/**
 * One step's verdict from every detector that watched it.
 *
 * A late or missing start fails the step outright: every tile must move within
 * the budget on the screenshots. A freeze fails it on the test pattern, where
 * every frame differs, from the screenshots or the counter alone. On real
 * footage a still scene is possible, so a screenshot freeze fails the step only
 * when the readout or the webcam saw a freeze too; otherwise it is noted. The
 * readout's own freezes, holds and slow rates always fail it, and so does a
 * webcam freeze, which is measured on the glass.
 */
export function judgeStep(
  evidence: StepEvidence,
  rules: StepRules = STEP_RULES
): StepVerdict {
  const reasons: string[] = []
  const notes: string[] = []
  const unmeasured: string[] = []
  let byRecording = 0
  let startMs: number | null = 0
  for (const tile of evidence.tiles) {
    const start = tile.motion.startMs
    const unseen = unseenStart(tile.motion, rules)
    if (unseen != null) {
      // Not "never started" nor "late": the pictures could not see.
      unmeasured.push(`${tile.tile} ${unseen}`)
      startMs = null
    } else if (start == null) {
      reasons.push(`${tile.tile} never started moving`)
      startMs = null
    } else {
      if (startMs != null) startMs = Math.max(startMs, start)
      const latest = start + (evidence.filmSpreadMs ?? 0)
      if (start > rules.startBudgetMs) {
        reasons.push(`${tile.tile} started after ${start} ms`)
      } else if (latest > rules.startBudgetMs) {
        // The film's dating puts the start either side of the budget.
        byRecording++
        unmeasured.push(
          `${tile.tile} not measured: filmed, it started between ${start} and ${latest} ms, either side of the ${(rules.startBudgetMs / 1000).toFixed(1)} s start budget, by when the recording's stop landed`
        )
      }
    }
  }
  if (evidence.readoutStartMs !== undefined) {
    const said = evidence.readoutStartMs
    if (said == null) {
      reasons.push('the player never said it was playing')
      startMs = null
    } else {
      // The readout is its own instrument: a late start it saw fails the
      // step even where the pictures could not see the start.
      if (said > rules.startBudgetMs && (startMs == null || said > startMs)) {
        reasons.push(`the player said it was playing only after ${said} ms`)
      }
      if (startMs != null && said > startMs) startMs = said
    }
  }
  if (evidence.landing != null) {
    const { wantSec, gotSec, toleranceSec } = evidence.landing
    if (gotSec == null) {
      reasons.push('no readout to say where the scrub landed')
    } else if (Math.abs(gotSec - wantSec) > toleranceSec) {
      reasons.push(
        `landed at ${gotSec.toFixed(1)} s, not within ${toleranceSec.toFixed(1)} s of ${wantSec.toFixed(1)} s`
      )
    }
  }
  const pattern = evidence.content !== 'real'
  const corroborated =
    (evidence.readout?.freezes.length ?? 0) > 0 ||
    (evidence.webcam?.freezes.length ?? 0) > 0
  for (const tile of evidence.tiles) {
    if (tile.motion.freezes.length > 0) {
      const text = `${tile.tile} picture stood still for ${tile.motion.longestFreezeMs} ms`
      if (pattern || corroborated) reasons.push(text)
      else notes.push(`${text} (uncorroborated on real footage)`)
    }
    if (tile.angle != null) {
      const { want, seen } = tile.angle
      const named = seen.filter((one): one is string => one != null)
      if (named.length === 0) {
        notes.push(`${tile.tile}: the picture's name could not be read`)
      } else if (!named.includes(want)) {
        reasons.push(`${tile.tile} showed ${named.at(-1)}, not ${want}`)
      }
    }
    if (tile.counter != null && !tile.counter.pass) {
      const sparse = sparseCounter(tile.counter, tile.motion, rules)
      for (const reason of tile.counter.reasons) {
        if (reason === sparse?.reason) {
          unmeasured.push(`${tile.tile} ${sparse.unmeasured}`)
        } else {
          reasons.push(`${tile.tile} ${reason}`)
        }
      }
    }
  }
  for (const end of evidence.takeEnds ?? []) {
    if (end.problem != null) reasons.push(`${end.tile} ${end.problem}`)
  }
  for (const { tile, dropped, total } of evidence.frames ?? []) {
    if (total > 0 && dropped / total > rules.maxDroppedShare) {
      reasons.push(
        `${tile} dropped ${Math.round((dropped / total) * 100)} % of its frames (${dropped} of ${total})`
      )
    }
  }
  if (evidence.readout != null && !evidence.readout.pass) {
    reasons.push(
      ...evidence.readout.reasons.map(reason => `readout: ${reason}`)
    )
  }
  if (evidence.webcam != null) {
    if (evidence.webcam.freezes.length > 0) {
      reasons.push(
        `webcam: screen stood still for ${evidence.webcam.longestFreezeMs} ms`
      )
    }
    const screen = evidence.tiles.some(tile => tile.motion.freezes.length > 0)
    if (screen !== evidence.webcam.freezes.length > 0) {
      notes.push('webcam and screenshots disagree about a freeze')
    }
  }
  return {
    step: evidence.step,
    pass: reasons.length === 0 && unmeasured.length === 0,
    startMs,
    reasons,
    notes,
    unmeasured,
    ...(unmeasured.length === 0
      ? {}
      : {
          unmeasuredBy:
            byRecording === unmeasured.length ? 'recording' : 'screenshots'
        })
  }
}
