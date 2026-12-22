import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

import { devicesUrl, handedClient, type MaestroDevice } from './maestro'
import {
  checkMotion,
  type MotionPage,
  type MotionReport,
  type ScreencastFrame
} from './motion'
import { toolPath } from './tools'

/**
 * Runs a motion job in a browser leased from the Mason hub, under the
 * end-to-end runner: `npm run -s e2e -- exec -- npm run -s motion-check --
 * <job.ts> [--out <dir>] [--mode motion|reduced|both]`. A job file
 * default-exports a `MotionJob`. Each step runs once with motion on and once
 * with `prefers-reduced-motion: reduce`, each mode in a browser of its own,
 * leased for that mode and released after it. Prints one line per step and a
 * summary; exit 1 when anything is flagged, 2 when a step could not run or
 * nothing changed after its action. Mason cannot yet set
 * `prefers-reduced-motion` (`applyReducedMotion`), so every reduced step is
 * an error that could not run.
 */

export interface MotionStep {
  /** Names the state change: the plan's UI changes row or pre-QA row it checks. */
  label: string
  /** Brings the page to the state before the change; not sampled. */
  prepare?: (page: JobPage) => Promise<unknown>
  /** Makes the change (a click, a key, a released answer); sampled. */
  act: (page: JobPage) => Promise<unknown>
  /** Elements whose flags are accepted elsewhere (say, a known defect outside the change): labels or patterns. */
  ignore?: Array<string | RegExp>
  /** Only one mode: some changes exist only with motion on, or only reduced. */
  modes?: Array<'motion' | 'reduced'>
}

export interface MotionJob {
  /** The page to open: a web address the hub's browsers reach (a pool stack, a seat), never this machine's loopback or LAN. */
  url: string
  viewport?: { width: number; height: number }
  /** Signs in or seeds the page once it is open; not sampled. */
  setup?: (page: JobPage) => Promise<unknown>
  steps: MotionStep[]
  /** How long nothing may change for the page to count as settled (ms, default 600). */
  quietMs?: number
  /** The longest wait to settle, before an action and after it (ms, default 6000). */
  maxMs?: number
}

/**
 * What a job's callbacks drive: the leased browser's Mason device handle,
 * which takes every Mason command (`tapOn`, `inputText`, `pressKey`,
 * `pointerDown`, `openLink`, …; Mason's `engine/docs/daemon/commands.md`),
 * and `evaluate`, which runs a JavaScript expression in the page and gives
 * back its value, through JSON (Mason's `evalBrowserScript`).
 */
export interface JobPage {
  device: MaestroDevice
  evaluate: (script: string) => Promise<unknown>
}

/** One mode's browser: what the job drives, what the sampler reads, and how it is released. */
export interface JobSession {
  page: JobPage
  motion: MotionPage
  close: () => Promise<unknown>
}

export interface JobBrowser {
  /** Why this mode's steps cannot run here, or null when they can. */
  cannotRun: (mode: 'motion' | 'reduced') => string | null
  /** A fresh browser for one mode, at the job's url and viewport. */
  open: (
    mode: 'motion' | 'reduced',
    page: { url: string; viewport: { width: number; height: number } }
  ) => Promise<JobSession>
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
 * Sets `prefers-reduced-motion: reduce` on a leased browser, or undefined
 * while Mason has no way to: its browser driver emulates
 * `prefers-color-scheme` alone, and a remote caller may pass Chrome no
 * flags. This is the one place to fill in once Mason has a media-feature
 * command; until then every reduced step is `NO_REDUCED_MOTION`.
 */
export const applyReducedMotion:
  ((device: MaestroDevice) => Promise<unknown>) | undefined = undefined

/** The error of every reduced-motion step while `applyReducedMotion` is undefined. */
export const NO_REDUCED_MOTION =
  'Mason cannot set prefers-reduced-motion on a browser yet: the reduced-motion run could not run'

/**
 * A browser for one mode, at the job's url and set up: a fresh one, so what
 * one mode's steps stored (cookies, `localStorage`) never reaches the
 * other's; it is closed again when that fails.
 */
async function openPage(
  job: MotionJob,
  browser: JobBrowser,
  mode: 'motion' | 'reduced'
): Promise<JobSession> {
  const session = await browser.open(mode, {
    url: job.url,
    viewport: job.viewport ?? { width: 402, height: 874 }
  })
  try {
    await job.setup?.(session.page)
    return session
  } catch (error) {
    await session.close().catch(() => undefined)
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
    const steps = job.steps.filter(
      step => step.modes === undefined || step.modes.includes(mode)
    )
    // A mode this browser cannot give fails each of its steps, unrun, never clean.
    const why = browser.cannotRun(mode)
    if (why !== null) {
      for (const step of steps) failed(mode, step.label, why)
      continue
    }
    // A page that cannot be opened fails this mode's steps; the other mode still runs.
    const opened = await openPage(job, browser, mode).catch(
      (error: unknown) => {
        failed(mode, SETUP, error)
        return undefined
      }
    )
    if (opened === undefined) continue
    const { page, motion } = opened
    // What entered with frames in one step, for a one-frame exit in a later one (exit-snap).
    const entered = new Set<string>()
    try {
      for (const step of steps) {
        try {
          await step.prepare?.(page)
          const report = await checkMotion(
            motion,
            `${step.label} (${mode})`,
            async () => await step.act(page),
            {
              dir: join(out, mode),
              reducedMotion: mode === 'reduced',
              ignore: step.ignore,
              entered,
              quietMs: job.quietMs,
              maxMs: job.maxMs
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
      await opened.close().catch(() => undefined)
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
      'usage: npm run -s e2e -- exec -- npm run -s motion-check -- <job.ts> [--out <dir>] [--mode motion|reduced|both]'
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
 * The `evalBrowserScript` body that runs `script`, a JavaScript expression,
 * and answers its value as JSON (Mason answers a script's value as a
 * string), awaited when it is a promise; a trailing semicolon is dropped.
 */
export function evalBody(script: string): string {
  const expression = script.trim().replace(/;+$/, '')
  return `return JSON.stringify({ v: await (\n${expression}\n) })`
}

/** The value `evalBody`'s answer carries, from the command's `data`. */
export function evalValue(answer: { data?: unknown }): unknown {
  return typeof answer.data === 'string' && answer.data !== ''
    ? (JSON.parse(answer.data) as { v?: unknown }).v
    : undefined
}

/** How a recording becomes frames and a strip becomes a picture, so a unit test can stand in for ffmpeg. */
export interface Media {
  /** The recording's frames, as JPEG bytes, each with its time from the recording's start (ms). */
  frames: (mp4: string) => Array<{ ms: number; jpeg: Buffer }>
  /** Draws `frames`, captioned, side by side under `label`, into the PNG `file`. */
  strip: (
    file: string,
    label: string,
    frames: Array<{ caption: string; jpeg: Buffer }>
  ) => void
}

/**
 * The frames and caption of the strip `checkMotion` asks a page to draw:
 * its `drawStrip` HTML holds each frame as a JPEG `data:` image followed by
 * its `<figcaption>`, and the label in the first `<div>`.
 */
export function stripOf(html: string): {
  label: string
  frames: Array<{ caption: string; jpeg: Buffer }>
} {
  const label = (/<div[^>]*>([^<]*)<\/div>/.exec(html)?.[1] ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')
  const frames = [
    ...html.matchAll(
      /<img src="data:image\/jpeg;base64,([^"]*)"><figcaption>([^<]*)<\/figcaption>/g
    )
  ].map(m => ({ caption: m[2], jpeg: Buffer.from(m[1], 'base64') }))
  return { label, frames }
}

/**
 * A Mason browser device as the page `checkMotion` samples: `evaluate`
 * over `evalBrowserScript`; a screencast made of a Mason recording, started
 * with `Page.startScreencast` and, at `Page.stopScreencast`, fetched,
 * decoded and handed to the listener frame by frame, each frame's time the
 * recording's start on this machine's clock plus its time in the recording
 * (good to about half a command's round trip); and strips drawn by `media`,
 * not by a browser.
 */
export function masonMotionPage(
  device: MaestroDevice,
  media: Media,
  scratch: string,
  now: () => number = Date.now
): MotionPage {
  const evaluate = async (script: string): Promise<unknown> =>
    evalValue(
      (await device.evalBrowserScript(evalBody(script))) as { data?: unknown }
    )
  let recordings = 0
  return {
    evaluate,
    createCDPSession: async () => {
      const listeners: Array<(e: ScreencastFrame) => void> = []
      let recording: { name: string; at: number } | undefined
      return {
        on: (_event, cb) => listeners.push(cb),
        send: async method => {
          if (method === 'Page.startScreencast') {
            const name = `motion-${++recordings}`
            await device.startRecording(name)
            recording = { name, at: now() }
          } else if (method === 'Page.stopScreencast' && recording != null) {
            const { at } = recording
            const answer = (await device.stopRecording()) as {
              data?: { path?: string }
            }
            recording = undefined
            const path = answer.data?.path
            if (path == null) return
            const mp4 = join(scratch, basename(path))
            writeFileSync(mp4, await device.artifact(path))
            for (const [i, frame] of media.frames(mp4).entries()) {
              for (const cb of listeners)
                cb({
                  data: frame.jpeg.toString('base64'),
                  sessionId: i,
                  metadata: { timestamp: (at + frame.ms) / 1000 }
                })
            }
            rmSync(mp4, { force: true })
          }
        },
        detach: async () => undefined
      }
    },
    browser: () => ({
      newPage: async () => {
        let html = ''
        return {
          setContent: async (content: string) => {
            html = content
          },
          screenshot: async ({ path }: { path: string }) => {
            const { label, frames } = stripOf(html)
            media.strip(path, label, frames)
          },
          close: async () => undefined
        }
      }
    })
  }
}

/** The frames and strips by the runner's ffmpeg and ffprobe (`TS_E2E_FFMPEG`, `TS_E2E_FFPROBE`). */
/* c8 ignore start: runs the real ffmpeg, which QA exercises. */
export function ffmpegMedia(
  env: Record<string, string | undefined>,
  scratch: string
): Media {
  const ffmpeg = toolPath('ffmpeg', env)
  const ffprobe = toolPath('ffprobe', env)
  const run = (bin: string, args: string[]): string =>
    execFileSync(bin, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  return {
    frames: mp4 => {
      const times = run(ffprobe, [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'frame=best_effort_timestamp_time',
        '-of',
        'csv=p=0',
        mp4
      ])
        .split('\n')
        .filter(line => line.trim() !== '')
        .map(line => Math.round(Number(line.split(',')[0]) * 1000))
      const dir = mkdtempSync(join(scratch, 'frames-'))
      try {
        run(ffmpeg, [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          mp4,
          '-fps_mode',
          'passthrough',
          '-vf',
          "scale='min(480,iw)':-2",
          '-q:v',
          '4',
          join(dir, '%06d.jpg')
        ])
        const files = readdirSync(dir).sort()
        return files.map((file, i) => ({
          ms: times[i] ?? times[times.length - 1] ?? 0,
          jpeg: readFileSync(join(dir, file))
        }))
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    strip: (file, label, frames) => {
      if (frames.length === 0) throw new Error('no frames to draw')
      const dir = mkdtempSync(join(scratch, 'strip-'))
      try {
        const inputs: string[] = []
        const cells: string[] = []
        frames.forEach((frame, i) => {
          writeFileSync(join(dir, `${i}.jpg`), frame.jpeg)
          writeFileSync(join(dir, `${i}.txt`), frame.caption)
          inputs.push('-i', join(dir, `${i}.jpg`))
          cells.push(
            `[${i}]scale=240:-2,pad=iw+4:ih+20:2:18:white,drawtext=textfile='${join(dir, `${i}.txt`)}':x=4:y=3:fontsize=12[c${i}]`
          )
        })
        writeFileSync(join(dir, 'label.txt'), label)
        const row =
          frames.length === 1
            ? '[c0]null[row]'
            : `${frames.map((_, i) => `[c${i}]`).join('')}hstack=inputs=${frames.length}[row]`
        run(ffmpeg, [
          '-hide_banner',
          '-loglevel',
          'error',
          ...inputs,
          '-filter_complex',
          `${cells.join(';')};${row};[row]pad=iw+8:ih+24:4:20:white,drawtext=textfile='${join(dir, 'label.txt')}':x=4:y=4:fontsize=12`,
          '-frames:v',
          '1',
          '-update',
          '1',
          '-y',
          file
        ])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }
}

/* c8 ignore stop */

/** The part of Mason's target client the tool uses: `lease` and `close` (Mason's `engine/docs/daemon/js.md`). */
export interface MasonTarget {
  lease: (options: Record<string, unknown>) => Promise<MaestroDevice>
  close: () => Promise<unknown>
}

/** How long each mode's lease runs: longer than any motion job takes. */
export const LEASE_SEC = 3600

/**
 * Browsers leased from the Mason hub through `target`, one per mode: any
 * free browser device (`platform: web`, `kind: browser`), opened at the
 * viewport's window size, a fresh profile of its lease's own, then sent to
 * the job's url. Its session's `close` releases the lease, by its handle.
 */
export function masonBrowser(
  target: MasonTarget,
  holder: string,
  media: Media,
  scratch: string,
  reducedMotion = applyReducedMotion
): JobBrowser {
  return {
    cannotRun: mode =>
      mode === 'reduced' && reducedMotion === undefined
        ? NO_REDUCED_MOTION
        : null,
    open: async (mode, { url, viewport }) => {
      const device = await target.lease({
        select: { platform: 'web', kind: 'browser' },
        ttlSec: LEASE_SEC,
        holder,
        attach: {
          platform: 'web',
          appId: 'about:blank',
          url: 'about:blank',
          extra: { windowSize: `${viewport.width}x${viewport.height}` }
        }
      })
      const close = async (): Promise<unknown> => await device.release()
      try {
        if (mode === 'reduced') await reducedMotion?.(device)
        await device.openLink(url)
        const motion = masonMotionPage(device, media, scratch)
        return {
          page: { device, evaluate: motion.evaluate },
          motion,
          close
        }
      } catch (error) {
        await close().catch(() => undefined)
        throw error
      }
    }
  }
}

/* c8 ignore start: the process entry, which leases a real browser from the hub. */
async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const url = process.env.MASON_URL ?? ''
  const token = process.env.MASON_API_KEY ?? ''
  if (url === '' || token === '')
    throw new Error(
      'the motion check leases its browser from the Mason hub: MASON_URL and MASON_API_KEY are not set (run it under npm run -s e2e -- exec)'
    )
  const loaded = require(args.job) as { default?: MotionJob }
  const job = loaded.default ?? (loaded as unknown as MotionJob)
  const { Mason } = handedClient(process.env)
  const target = (await Mason.connect({
    url: devicesUrl(url),
    token
  })) as unknown as MasonTarget
  // However the tool ends, the leases this process took end with it.
  const end = (signal: string): void => {
    target
      .close()
      .catch(() => undefined)
      .finally(() => {
        console.error(`error: stopped by ${signal}`)
        process.exit(2)
      })
      .catch(() => undefined)
  }
  process.once('SIGINT', end)
  process.once('SIGTERM', end)
  mkdirSync(args.out, { recursive: true })
  const scratch = mkdtempSync(join(tmpdir(), 'motion-check-'))
  try {
    const media = ffmpegMedia(process.env, scratch)
    const browser = masonBrowser(
      target,
      `motion-check ${basename(args.job)} @${hostname()}`,
      media,
      scratch
    )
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
    rmSync(scratch, { recursive: true, force: true })
    await target.close()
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
