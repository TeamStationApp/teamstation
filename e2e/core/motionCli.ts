import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

<<<<<<< origin/develop
import { localChrome } from './browserCdp'
import { checkMotion, type MotionReport } from './motion'
import type { Page } from './web'
=======
import type { Page } from 'puppeteer'

import { type Accepted, checkMotion, type MotionReport } from './motion'
>>>>>>> paul/schedulingImprovements

/**
 * Runs a motion job in a local Chrome: `npm run -s motion-check -- <job.ts>
 * [--out <dir>] [--mode motion|reduced|both]`. A job file default-exports a
 * `MotionJob`. Each step runs once with motion on and once with
 * `prefers-reduced-motion: reduce`, each mode in a page of its own, in a
 * browser context of its own. Prints one line per step and a summary; exit 1
 * when anything is flagged, 2 when a step could not run or nothing changed
 * after its action.
 */

export interface MotionStep {
  /** Names the state change: the plan's UI changes row or pre-QA row it checks. */
  label: string
  /** Brings the page to the state before the change; not sampled. */
  prepare?: (page: JobPage) => Promise<unknown>
  /** Makes the change (a click, a key, a released answer); sampled. */
  act: (page: JobPage) => Promise<unknown>
  /** Elements whose flags are accepted elsewhere (say, a known defect outside the change). */
  ignore?: Accepted[]
  /** Only one mode: some changes exist only with motion on, or only reduced. */
  modes?: Array<'motion' | 'reduced'>
}

export interface MotionJob {
  /** The page to open: a pool stack, a seat, a bundled screen. */
  url: string
  viewport?: { width: number; height: number }
  /** Signs in or seeds the page once it is open; not sampled. */
  setup?: (page: JobPage) => Promise<unknown>
  steps: MotionStep[]
  /** How long nothing may change for the page to count as settled (ms, default 600). */
  quietMs?: number
  /** The longest wait to settle, before an action and after it (ms, default 6000). */
  maxMs?: number
  /** Draws a frame strip for a clean step too, as proof of its motion. */
  stripAlways?: boolean
}

/** The puppeteer page a job drives, with all of puppeteer's methods. */
export type JobPage = Page

/** A browser context: its own cookies and storage. */
export interface JobContext {
  newPage: () => Promise<JobPage>
  close: () => Promise<unknown>
}

export interface JobBrowser {
  createBrowserContext: () => Promise<JobContext>
  close: () => Promise<unknown>
}

export interface JobResult {
  mode: 'motion' | 'reduced'
  label: string
  report?: MotionReport
  error?: string
}

/** The label of a mode's result when its page could not be opened or set up. */
export const SETUP = 'open and set up the page'

/**
 * A page for one mode, at the job's url and set up, in a fresh browser
 * context, so what one mode's steps stored (cookies, `localStorage`) never
 * reaches the other's; the context is closed again when that fails.
 */
async function openPage(
  job: MotionJob,
  browser: JobBrowser,
  mode: 'motion' | 'reduced'
): Promise<{ page: JobPage; context: JobContext }> {
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    await page.setViewport(job.viewport ?? { width: 402, height: 874 })
    await page.emulateMediaFeatures([
      {
        name: 'prefers-reduced-motion',
        value: mode === 'reduced' ? 'reduce' : 'no-preference'
      }
    ])
    await page.goto(job.url, { waitUntil: 'networkidle2' })
    await job.setup?.(page)
    return { page, context }
  } catch (error) {
    await context.close().catch(() => undefined)
    throw error
  }
}

/** The error of a step whose action changed nothing the sampler saw. */
export const UNCHANGED =
  'nothing changed after the action: the state change was never sampled (it started after the page settled, or never)'

export async function runJob(
  job: MotionJob,
  browser: JobBrowser,
  out: string,
  modes: Array<'motion' | 'reduced'>,
  log: (line: string) => void = console.log
): Promise<JobResult[]> {
  const results: JobResult[] = []
  const failed = (
    mode: 'motion' | 'reduced',
    label: string,
    error: unknown
  ): void => {
    const message = error instanceof Error ? error.message : String(error)
    results.push({ mode, label, error: message })
    log(`ERR  ${mode.padEnd(7)} ${label}: ${message}`)
  }
  for (const mode of modes) {
    // A page that cannot be opened fails this mode's steps; the other mode still runs.
    const opened = await openPage(job, browser, mode).catch(
      (error: unknown) => {
        failed(mode, SETUP, error)
        return undefined
      }
    )
    if (opened === undefined) continue
    const { page, context } = opened
    // What entered with frames in one step, for a one-frame exit in a later one (exit-snap).
    const entered = new Set<string>()
    try {
      for (const step of job.steps) {
        if (step.modes !== undefined && !step.modes.includes(mode)) continue
        try {
          await step.prepare?.(page)
          const report = await checkMotion(
            page,
            `${step.label} (${mode})`,
            async () => await step.act(page),
            {
              dir: join(out, mode),
              reducedMotion: mode === 'reduced',
              ignore: step.ignore,
              entered,
              quietMs: job.quietMs,
              maxMs: job.maxMs,
              stripAlways: job.stripAlways
            }
          )
          if (!report.changed) {
            results.push({ mode, label: step.label, report, error: UNCHANGED })
            log(
              `ERR  ${mode.padEnd(7)} ${step.label}: ${UNCHANGED}, ${report.frames} frames${unsettled(report)}`
            )
            continue
          }
          results.push({ mode, label: step.label, report })
          log(
            `${report.flags.length > 0 ? 'FLAG' : 'ok  '} ${mode.padEnd(7)} ${step.label}: ${report.flags.length > 0 ? report.flags.map(f => `${f.kind}: ${f.detail}`).join('; ') : `${report.frames} frames, clean`}${unsettled(report)}`
          )
        } catch (error) {
          failed(mode, step.label, error)
        }
      }
    } finally {
      await context.close().catch(() => undefined)
    }
  }
  return results
}

/** What a line adds when the page never went still around the action, or nothing. */
export function unsettled(report: MotionReport): string {
  const { before, after } = report.settled
  if (before && after) return ''
  const when =
    !before && !after
      ? 'before or after the action'
      : before
        ? 'after the action'
        : 'before the action'
  return ` (never settled ${when}: its first or last frame may be mid-motion)`
}

/** The `summary.json` entries: one per step and mode. */
export function summaryOf(results: JobResult[]): object[] {
  return results.map(r => ({
    mode: r.mode,
    label: r.label,
    error: r.error,
    flags: r.report?.flags.length ?? 0,
    settled: r.report?.settled,
    changed: r.report?.changed,
    report: r.report?.report,
    strip: r.report?.strip
  }))
}

/** 0 when clean, 1 when anything is flagged, 2 when a step could not run or changed nothing. */
export function exitCode(results: JobResult[]): number {
  if (results.some(r => r.error !== undefined)) return 2
  return results.some(r => (r.report?.flags.length ?? 0) > 0) ? 1 : 0
}

/**
 * Why this machine may not run a job, or null when it may. The check drives a
 * browser flat out, which belongs on a test machine (a Mason test machine, an
 * e2e node), not a workstation: a Mac refuses unless MOTION_CHECK_LOCAL=1.
 */
export function refusal(
  platform: string,
  env: Record<string, string | undefined>
): string | null {
  if (platform !== 'darwin' || env.MOTION_CHECK_LOCAL === '1') return null
  return 'the motion check runs on a test machine, not a workstation: run it on a Mason test machine or an e2e node (MOTION_CHECK_LOCAL=1 overrides)'
}

export function parseArgs(argv: string[]): {
  job: string
  out: string
  modes: Array<'motion' | 'reduced'>
} {
  let job = ''
  let out = ''
  let mode = 'both'
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out = argv[++i] ?? ''
    else if (argv[i] === '--mode') mode = argv[++i] ?? ''
    else if (job === '') job = argv[i]
    else throw new Error(`unexpected argument ${argv[i]}`)
  }
  if (job === '')
    throw new Error(
      'usage: npm run -s motion-check -- <job.ts> [--out <dir>] [--mode motion|reduced|both]'
    )
  if (!['motion', 'reduced', 'both'].includes(mode))
    throw new Error(`--mode is motion, reduced or both, not ${mode}`)
  return {
    job: resolve(job),
    out: resolve(
      out !== ''
        ? out
        : join('motion-check', new Date().toISOString().replace(/[:.]/g, '-'))
    ),
    modes:
      mode === 'both' ? ['motion', 'reduced'] : [mode as 'motion' | 'reduced']
  }
}

/**
 * How to launch the browser: headless, and without Chrome's sandbox when run
 * as root (a test machine), which Chrome refuses otherwise, or when
 * `MOTION_CHECK_NO_SANDBOX=1` asks for it (a Linux that keeps unprivileged
 * users from the namespaces the sandbox needs).
 */
export function launchOptions(
  uid: number | undefined,
  env: Record<string, string | undefined>
): {
  headless: true
  args: string[]
} {
  const bare = uid === 0 || env.MOTION_CHECK_NO_SANDBOX === '1'
  return { headless: true, args: bare ? ['--no-sandbox'] : [] }
}

/** A launch failure's message, with the way past one about Chrome's sandbox. */
export function launchError(message: string): string {
  return /sandbox/i.test(message)
    ? `${message} (MOTION_CHECK_NO_SANDBOX=1 runs Chrome without its sandbox)`
    : message
}

/**
 * Whether puppeteer's Chrome must be installed first: the checkout's
 * `.npmrc` sets `ignore-scripts`, so `npm ci` never downloads it. A
 * `PUPPETEER_EXECUTABLE_PATH` names a browser of its own.
 */
export function needsBrowser(
  executable: string,
  exists: (path: string) => boolean,
  env: Record<string, string | undefined>
): boolean {
  if ((env.PUPPETEER_EXECUTABLE_PATH ?? '') !== '') return false
  return !exists(executable)
}

/* c8 ignore start: the process entry, which launches a real Chrome. */
async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const refused = refusal(process.platform, process.env)
  if (refused !== null) throw new Error(refused)

  const loaded = require(args.job) as { default?: MotionJob }
  const job = loaded.default ?? (loaded as unknown as MotionJob)
  if (
    needsBrowser(await localChrome.executablePath(), existsSync, process.env)
  ) {
    const installed = spawnSync(
      'npx',
      ['puppeteer', 'browsers', 'install', 'chrome'],
      { stdio: 'inherit' }
    )
    if (installed.status !== 0)
      throw new Error(
        'could not install Chrome: npx puppeteer browsers install chrome'
      )
  }
  const browser = (await localChrome
    .launch(launchOptions(process.getuid?.(), process.env))
    .catch((error: unknown) => {
      throw new Error(
        launchError(error instanceof Error ? error.message : String(error))
      )
    })) as unknown as JobBrowser
  mkdirSync(args.out, { recursive: true })
  try {
    const results = await runJob(job, browser, args.out, args.modes)
    const flagged = results.filter(r => (r.report?.flags.length ?? 0) > 0)
    writeFileSync(
      join(args.out, 'summary.json'),
      JSON.stringify(summaryOf(results), null, 1) + '\n'
    )
    console.log(
      `motion check: ${results.length} checks, ${flagged.length} flagged, ${results.filter(r => r.error !== undefined).length} errors; reports in ${args.out}`
    )
    process.exitCode = exitCode(results)
  } finally {
    await browser.close()
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(
      `error: ${error instanceof Error ? error.message : String(error)}`
    )
    process.exit(2)
  })
}
/* c8 ignore stop */
