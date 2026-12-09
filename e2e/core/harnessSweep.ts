import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import type { Socket } from 'node:net'
import { join } from 'node:path'

/** A scenario as `e2e/manifest.json` lists it: what the sweep needs of it. */
export interface ManifestScenario {
  id: string
  file: string
  stack: string
  minutes: number
  surfaces: Record<string, unknown>
}

/** One scenario on one surface, or why the sweep leaves it out. */
export interface HarnessRun {
  id: string
  surface: string
  minutes: number
  skip?: string
}

/** The surfaces a droplet sweep drives: a browser of its own. */
const SWEEP_SURFACES = new Set(['web-chromium'])

/**
 * Scenarios that play the app's own video, which is HEVC (`playable.ts`):
 * Chrome on a droplet decodes no HEVC, as the legacy scripts' `hevc` need
 * says, so they wait for a machine that does.
 */
const PLAYS_HEVC = new Set([
  'assistant/chat/links-in-pane#angle-link-fills-only-the-pane',
  'assistant/chat/links-in-pane#chart-opens-over-the-angle-view',
  'assistant/chat/split-view#video-keeps-playing'
])

/**
 * The runs the sweep makes of a harness file (`e2e/tests/…`): each of its
 * scenarios on each surface it names. A phone's, a simulator's or iOS
 * Safari's surface waits for the device pass, and a scenario that runs
 * against a deployed seat for a seat; each is listed with why.
 */
export function harnessRuns(
  file: string,
  scenarios: readonly ManifestScenario[]
): HarnessRun[] {
  return scenarios
    .filter(scenario => scenario.file === file)
    .flatMap(scenario =>
      Object.keys(scenario.surfaces).map(surface => ({
        id: scenario.id,
        surface,
        minutes: scenario.minutes,
        ...(!SWEEP_SURFACES.has(surface)
          ? {
              skip: `${surface} needs its device, which this sweep has none of`
            }
          : scenario.stack === 'seat'
            ? {
                skip: 'runs against a deployed seat, which this sweep has none of'
              }
            : PLAYS_HEVC.has(scenario.id)
              ? {
                  skip: "plays the app's HEVC video, which this sweep's Chrome cannot decode"
                }
              : {})
      }))
    )
}

/**
 * Why the sweep leaves a harness file out, or null to run it: the streaming
 * scenarios are owned apart from this suite, as its streaming scripts are,
 * and every other spec runs only through teamstation-devops, whose runner
 * procures what it needs: `e2e run` refuses it (`refuseOutsideStreaming`).
 */
export function harnessDisabled(
  file: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (file.startsWith('e2e/tests/streaming/'))
    return env.E2E_STREAMING === '1'
      ? null
      : 'streaming: owned apart from this suite; E2E_STREAMING=1 runs it'
  return SPEC_FILE.test(file)
    ? `runs through teamstation-devops: npm run e2e -- run ${file}`
    : null
}

/** A spec under `e2e/tests/`: a `*.e2e.ts` or `*.integration.ts` file. */
const SPEC_FILE = /^e2e\/tests\/.+\.(e2e|integration)\.tsx?$/

/** How a run ended, as `awaitHarnessRun` saw it. */
export interface RunEnd {
  /** Its exit code: null when a signal ended it, or it never started. */
  code: number | null
  /** The signal that ended it, when one did. */
  signal: NodeJS.Signals | null
  /** The sweep stopped it at its limit. */
  timedOut: boolean
  /** The last of what it printed to stderr, or why it could not start. */
  stderr: string
}

/**
 * Why a run left no `result.json`: stopped at the sweep's limit, its exit
 * code, the signal that ended it, or that it never started, with the last
 * line worth reading that it printed to stderr.
 */
export function harnessFailure(end: RunEnd, timeoutMs: number): string {
  // A run that exited with a code of its own as its limit fired ended itself.
  const stopped = end.timedOut && end.code == null
  const limit =
    timeoutMs < 60_000
      ? `${Math.round(timeoutMs / 1000)} s`
      : `${Math.round(timeoutMs / 60_000)} min`
  const ended = stopped
    ? `stopped after ${limit}`
    : end.code != null
      ? `exit ${end.code}, no result.json`
      : end.signal != null
        ? `ended by ${end.signal}, no result.json`
        : 'did not start'
  const last = reasonLine(end.stderr)
  return last === '' ? ended : `${ended}: ${last}`
}

/**
 * A stack frame: `at fn (file:line:col)`, `at fn (native)`, `at fn
 * (<anonymous>)` or `at file:line:col`, with the ` {` an error's
 * properties follow.
 */
const STACK_FRAME =
  /^at (.+ \((.+:\d+:\d+|native|<anonymous>)\)|\S+:\d+:\d+)( \{)?$/

/** An uncaught exception's first line: `Error: …`, `TypeError: …`, `Error [CODE]: …`. */
const ERROR_HEADER = /^(\w+)?Error( \[[A-Z_]+\])?: /

/**
 * The line of stderr that says why: an uncaught exception's header when it
 * printed one, else the last line that says something, which is not blank, a
 * stack frame, an error's property or the brace that closes them, nor the
 * Node.js version line an uncaught exception ends with.
 */
function reasonLine(stderr: string): string {
  const lines = stderr.split('\n').map(line => line.trim())
  const header = lines.filter(line => ERROR_HEADER.test(line)).at(-1)
  if (header != null) return header
  return (
    lines
      .filter(
        line =>
          line !== '' &&
          line !== '}' &&
          !STACK_FRAME.test(line) &&
          !/^Node\.js v\d/.test(line)
      )
      .at(-1) ?? ''
  )
}

/** How much of a run's stderr the sweep keeps: its tail. */
const STDERR_KEPT = 4000

/**
 * `kept` and `chunk` together, cut to their last `STDERR_KEPT` characters,
 * dropping the line the cut began inside so no fragment reads as a reason.
 */
export function appendTail(kept: string, chunk: string): string {
  const all = kept + chunk
  if (all.length <= STDERR_KEPT) return all
  const tail = all.slice(-STDERR_KEPT)
  const start = tail.indexOf('\n')
  return start < 0 ? '' : tail.slice(start + 1)
}

/** The scenarios `e2e/manifest.json` lists. */
export function manifestScenarios(cwd: string): ManifestScenario[] {
  return (
    JSON.parse(readFileSync(join(cwd, 'e2e/manifest.json'), 'utf8')) as {
      scenarios: ManifestScenario[]
    }
  ).scenarios
}

/** A run's outcome as the sweep counts it, from the status `result.json` holds. */
export function sweepStatus(
  status: string | undefined
): 'passed' | 'failed' | 'blocked' {
  if (status === 'passed' || status === 'passed-degraded') return 'passed'
  if (status === 'blocked') return 'blocked'
  // Failed, quarantined, needs-review, unbaselined, or no result at all: a
  // run that did not pass is not passed over.
  return 'failed'
}

/** How long a run's stderr is read after it exits; what comes later is dropped. */
export const STDERR_GRACE_MS = 1000

/**
 * Waits for a run to end, killing it past `timeoutMs`, and keeps the last of
 * what it printed to stderr: a run that ends with no result says why there.
 * It ends when the run's stderr closes, or `graceMs` after the run exits,
 * whichever comes first: a descendant that inherited the run's stderr (a
 * streaming run's screen capture) can hold it open past the run, and the
 * sweep does not wait on it. The pipe is then left open, drained and not
 * recorded, so such a descendant can still write to it. A run that cannot
 * start ends at once, with why.
 */
export async function awaitHarnessRun(
  child: ChildProcess,
  timeoutMs: number,
  graceMs = STDERR_GRACE_MS
): Promise<RunEnd> {
  let stderr = ''
  let reading = true
  // Decoded across chunks, so a character split between two reads survives.
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    if (reading) stderr = appendTail(stderr, chunk)
  })
  return await new Promise<RunEnd>(resolve => {
    let timedOut = false
    let grace: ReturnType<typeof setTimeout> | undefined
    let ended = false
    const finish = (end: Omit<RunEnd, 'stderr'>): void => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      clearTimeout(grace)
      reading = false
      ;(child.stderr as Socket | null)?.unref()
      resolve({ ...end, stderr })
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.once('exit', (code, signal) => {
      // Ended on its own or by the kill: the limit no longer applies.
      clearTimeout(timer)
      grace = setTimeout(() => {
        finish({ code, signal, timedOut })
      }, graceMs)
    })
    child.on('error', error => {
      // Only a process that never started ends here; a failed kill of a
      // running one still ends at its exit.
      if (child.pid != null) return
      stderr = `${stderr}\n${error.message}`
      finish({ code: null, signal: null, timedOut: false })
    })
    child.on('close', (code, signal) => {
      finish({ code, signal, timedOut })
    })
  })
}

/**
 * Runs one scenario on one surface through `e2e run`, in a run directory
 * of its own under `artifacts`, and answers how it ended and why. A run
 * past `timeoutMs` is stopped and failed.
 */
export async function runHarness(
  cwd: string,
  run: HarnessRun,
  artifacts: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): Promise<{ status: 'passed' | 'failed' | 'blocked'; reason?: string }> {
  const runDir = join(
    artifacts,
    `${run.id.replace(/[^a-zA-Z0-9-]+/g, '_')}-${run.surface}`
  )
  mkdirSync(runDir, { recursive: true })
  const child = spawn(
    process.execPath,
    [
      '-r',
      'sucrase/register',
      'e2e/core/cli.ts',
      'run',
      run.id,
      '--surface',
      run.surface,
      '--run-dir',
      runDir
    ],
    { cwd, env, stdio: ['ignore', 'ignore', 'pipe'] }
  )
  const end = await awaitHarnessRun(child, timeoutMs)
  const file = join(runDir, 'result.json')
  if (!existsSync(file))
    return { status: 'failed', reason: harnessFailure(end, timeoutMs) }
  const result = JSON.parse(readFileSync(file, 'utf8')) as {
    status?: string
    reason?: string
  }
  const status = sweepStatus(result.status)
  if (result.reason?.startsWith('disabled: ') === true)
    console.warn(`WARNING ${run.id}@${run.surface}: ${result.reason}`)
  return status === 'passed'
    ? { status }
    : {
        status,
        reason: `${result.status ?? 'no status'}${result.reason == null ? '' : `: ${result.reason}`}`
      }
}
