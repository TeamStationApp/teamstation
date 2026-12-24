import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { HarnessError } from './result'

/** The default share of pixels allowed to differ, and the most any checkpoint may. */
export const DEFAULT_MAX_DIFFERING_PERCENT = 0.1
export const MAX_DIFFERING_PERCENT = 1

export interface GoldenOptions {
  mask?: Array<Record<string, unknown>>
  /** Above the default only with a `reason`. Lint rejects anything above 1%. */
  maxDifferingPercent?: number
  reason?: string
  /**
   * Leaves an iPhone's status bar out of the comparison: its clock, signal,
   * battery and link back to another app are the phone's, not the app's. The
   * other surfaces compare the whole screen.
   */
  excludeIosStatusBar?: boolean
}

/** A box in a screenshot's own pixels. */
export interface PixelBox {
  x: number
  y: number
  width: number
  height: number
}

/**
 * How tall an iPhone's status bar is, in points, by its portrait window: iOS's
 * top safe area. Mason reports a phone's size but not its safe area.
 */
const IPHONE_STATUS_BARS = new Map([
  ['390x844', 47],
  ['393x852', 59],
  ['402x874', 62],
  ['430x932', 59],
  ['440x956', 62]
])

/**
 * The status bar's box in `frame`, a PNG of the screen of a phone of
 * `deviceClass`, at the frame's own scale. Undefined where there is none: off
 * iOS, and in landscape, where an iPhone hides it.
 */
export function iosStatusBarBox(
  deviceClass: string,
  frame: Uint8Array
): PixelBox | undefined {
  const size = /^ios-.*-(\d+)x(\d+)-[^-]+$/.exec(deviceClass)
  if (size == null) return undefined
  // A PNG's first chunk holds its width and height, as big-endian words.
  const header = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  const width = header.getUint32(16)
  if (width > header.getUint32(20)) return undefined
  const points = IPHONE_STATUS_BARS.get(`${size[1]}x${size[2]}`)
  if (points == null)
    throw new HarnessError(
      `excludeIosStatusBar: no status bar height for ${deviceClass}; add its size to IPHONE_STATUS_BARS`
    )
  const scale = width / Number(size[1])
  return { x: 0, y: 0, width, height: Math.round(points * scale) }
}

export type VisualVerdictName = 'pass' | 'fail' | 'unbaselined'

export interface VisualVerdict {
  verdict: VisualVerdictName
  key: string
  mask: unknown[]
  /** The boxes left out of the comparison, in the capture's pixels. */
  exclude?: PixelBox[]
  capturePath?: string
  goldenPath?: string
  sha256?: string
  diffPath?: string
  matchPercentage?: number
  differingPixels?: number
  totalPixels?: number
  detail?: string
}

interface ScreenshotData {
  code?: string
  matchPercentage?: number
  differingPixels?: number
  totalPixels?: number
  diffPath?: string
  capturePath?: string
}

interface CommandError extends Error {
  code?: string
  result?: { data?: ScreenshotData }
}

/**
 * The masks as maestro-d takes them. maestro-d masks the one element a
 * selector finds; a CSS mask marked `every` stands for each drawn element
 * it matches, one entry each by its index among the matches, and for none
 * when nothing it matches is drawn. Every other mask goes as it is, and
 * still fails a checkpoint when it matches nothing.
 */
export async function expandMasks(
  mask: ReadonlyArray<Record<string, unknown>>,
  drawn?: (css: string) => Promise<number[]>
): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = []
  for (const entry of mask) {
    const { every, ...rest } = entry
    if (every !== true || typeof rest.css !== 'string' || drawn == null) {
      out.push(rest)
      continue
    }
    for (const index of await drawn(rest.css))
      out.push({ ...rest, index: String(index) })
  }
  return out
}

export interface DirCompareInputs {
  device: {
    assertScreenshot: (options: Record<string, unknown>) => Promise<{
      data?: ScreenshotData
    }>
  }
  runDir: string
  key: string
  golden: GoldenOptions
  /** The runner's folder of goldens, `<goldensDir>/<goldenKey>.png`. */
  goldensDir: string
  /** Boxes to leave out of the comparison, in the capture's pixels. */
  exclude?: PixelBox[]
  /** On the web, the indices of the drawn elements a CSS selector matches. */
  drawn?: (css: string) => Promise<number[]>
}

/** Where a screen that differs from its golden, or has none, is written for the caller. */
export function goldensOutPath(runDir: string, key: string): string {
  return join(runDir, 'goldens-out', `${key}.png`)
}

/**
 * Compares against `<goldensDir>/<goldenKey>.png`, the golden the runner
 * fetched and checked against its pin: the only comparison. A screen that
 * differs, or has no golden, is written to
 * `<runDir>/goldens-out/<goldenKey>.png` for the caller to look at and
 * accept; one with no golden in the directory is unbaselined whatever the
 * device answers.
 */
export async function compareGoldenInDir(
  inputs: DirCompareInputs
): Promise<VisualVerdict> {
  const { device, runDir, key, golden, goldensDir } = inputs
  const expected = join(goldensDir, `${key}.png`)
  const capture = join(runDir, 'captures', `${key}.png`)
  mkdirSync(dirname(capture), { recursive: true })
  const mask = await expandMasks(golden.mask ?? [], inputs.drawn)
  const has = existsSync(expected)
  const base: VisualVerdict = {
    verdict: 'unbaselined',
    key,
    mask,
    ...(inputs.exclude == null ? {} : { exclude: inputs.exclude }),
    capturePath: capture
  }
  const read = (data: ScreenshotData | undefined): VisualVerdict => ({
    ...base,
    verdict: 'pass',
    ...(has ? { goldenPath: expected } : {}),
    ...(data?.diffPath == null ? {} : { diffPath: data.diffPath }),
    ...(data?.matchPercentage == null
      ? {}
      : { matchPercentage: data.matchPercentage }),
    ...(data?.differingPixels == null
      ? {}
      : { differingPixels: data.differingPixels }),
    ...(data?.totalPixels == null ? {} : { totalPixels: data.totalPixels })
  })
  const writeOut = (verdict: VisualVerdict): VisualVerdict => {
    if (existsSync(capture)) {
      const out = goldensOutPath(runDir, key)
      mkdirSync(dirname(out), { recursive: true })
      copyFileSync(capture, out)
    }
    return verdict
  }
  try {
    const reply = await device.assertScreenshot({
      path: expected,
      mask,
      ...(inputs.exclude == null
        ? {}
        : { regions: { exclude: inputs.exclude } }),
      requireBaseline: true,
      captureOut: capture,
      thresholdPercentage:
        100 - (golden.maxDifferingPercent ?? DEFAULT_MAX_DIFFERING_PERCENT)
    })
    // No golden in the directory is unbaselined, whatever the device answered.
    if (!has)
      return writeOut({
        ...read(reply.data),
        verdict: 'unbaselined',
        detail: `no golden for ${key}`
      })
    return read(reply.data)
  } catch (error) {
    const failure = error as CommandError
    if (failure.code !== 'COMMAND_FAILED') {
      throw new HarnessError(`assertScreenshot: ${failure.message}`)
    }
    const data = failure.result?.data
    if (data?.code === 'BASELINE_MISSING' || !has) {
      return writeOut({
        ...read(data),
        verdict: 'unbaselined',
        detail: `no golden for ${key}`
      })
    }
    return writeOut({ ...read(data), verdict: 'fail', detail: failure.message })
  }
}

/** The differing and missing goldens of a run's checkpoints, for `result.json`. */
export function goldensOf(records: ReadonlyArray<{ visual?: VisualVerdict }>): {
  differs: string[]
  missing: string[]
} {
  const differs: string[] = []
  const missing: string[] = []
  for (const record of records) {
    if (record.visual?.verdict === 'fail') differs.push(record.visual.key)
    if (record.visual?.verdict === 'unbaselined')
      missing.push(record.visual.key)
  }
  return { differs, missing }
}

/** How `reference` runs the splash renderer: `spawnSync`, or a stand-in. */
export type RenderReference = (
  file: string,
  args: string[],
  options: { cwd: string }
) => { status: number | null; stderr: string }

const renderReference: RenderReference = (file, args, options) => {
  const ran = spawnSync(file, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'inherit', 'pipe']
  })
  if (ran.error != null) throw ran.error
  return { status: ran.status, stderr: ran.stderr }
}

/**
 * The splash's reference frame for a size and scale, `<w>x<h>@<scale>`,
 * frozen at `t` seconds: rendered into `dir` by
 * scripts/splash/buildSplashAssets.mjs the first time a size is asked for,
 * and answered as its path. A comparison's reference is local work, so it
 * is made here, in the assertion layer, never by a rig.
 */
export function reference(
  options: { dir: string; size: string; t: number },
  run: RenderReference = renderReference
): string {
  const file = join(options.dir, `reference-${options.size}-t${options.t}.png`)
  if (existsSync(file)) return file
  mkdirSync(options.dir, { recursive: true })
  const made = run(
    process.execPath,
    [
      'scripts/splash/buildSplashAssets.mjs',
      '--frames',
      options.dir,
      '--sizes',
      options.size
    ],
    { cwd: join(__dirname, '..', '..') }
  )
  if (made.status !== 0 || !existsSync(file))
    throw new Error(
      `no reference frame ${file}: ${made.stderr.trim().slice(-300)}`
    )
  return file
}
