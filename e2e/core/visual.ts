import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { olderChromiumGolden, type OlderGolden } from './goldens'
import { BlockedError, HarnessError } from './result'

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
  /**
   * Leaves an Android phone's status bar out of the comparison, as
   * `excludeIosStatusBar` does an iPhone's: its height is read from the
   * phone's tree. The other surfaces compare the whole screen.
   */
  excludeAndroidStatusBar?: boolean
  /**
   * Boxes left out of the comparison, in the capture's pixels: for what
   * differs from run to run where no `mask` reaches, such as a person's tint
   * on the page under an app's open dialog, whose tree holds the dialog alone.
   */
  exclude?: PixelBox[]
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
 * top safe area, the tallest among the phones of a size. Mason reports a
 * phone's size but not its safe area.
 */
const IPHONE_STATUS_BARS = new Map([
  ['375x812', 50],
  ['390x844', 47],
  ['393x852', 59],
  ['402x874', 62],
  ['414x896', 48],
  ['420x912', 68],
  ['428x926', 47],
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

/** A node of a phone's tree, as far as its status bar goes. */
interface BarNode {
  id?: string
  bounds?: PixelBox
  children?: BarNode[]
}

/** The first of Android's own status bar nodes in a tree that has a size. */
function statusBarOf(node: BarNode): PixelBox | undefined {
  const { id = '', bounds } = node
  if (
    /^com\.android\.systemui:id\/status_bar(_container)?$/.test(id) &&
    bounds != null &&
    bounds.width > 0 &&
    bounds.height > 0
  )
    return bounds
  for (const child of node.children ?? []) {
    const found = statusBarOf(child)
    if (found != null) return found
  }
  return undefined
}

/**
 * The status bar's box in the screen of an Android phone of `deviceClass`,
 * from its `tree`, whose bounds are the capture's pixels. Undefined off
 * Android. A tree with no status bar is a harness error: the comparison would
 * otherwise count the phone's clock without a word.
 */
export function androidStatusBarBox(
  deviceClass: string,
  tree: unknown
): PixelBox | undefined {
  if (!deviceClass.startsWith('android-')) return undefined
  const bar = statusBarOf(tree as BarNode)
  if (bar == null)
    throw new HarnessError(
      `excludeAndroidStatusBar: no status bar in the tree of ${deviceClass}`
    )
  const { x, y, width, height } = bar
  return { x, y, width, height }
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
  /** Set when no golden of the screen's own Chrome major exists: the older one compared with. */
  olderGolden?: OlderGolden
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

/**
 * The marker the runner writes beside the goldens it fetched, in place of a
 * pinned golden no stage of the testing Space holds:
 * `<goldensDir>/<goldenKey>.missing`, holding the `setup-gap:goldens-imported`
 * reason (runner/goldens.mjs MISSING_SUFFIX).
 */
export const MISSING_GOLDEN = '.missing'

/** Where a screen that differs from its golden, or has none, is written for the caller. */
export function goldensOutPath(runDir: string, key: string): string {
  return join(runDir, 'goldens-out', `${key}.png`)
}

/** Where the older Chrome's golden a screen differed from is kept, beside the screen in `goldens-out`. */
export function goldensOlderPath(runDir: string, key: string): string {
  return join(runDir, 'goldens-older', `${key}.png`)
}

/** How far a screen was from its golden, as a share of the pixels where the device counted them. */
function differenceOf(verdict: VisualVerdict): string | undefined {
  const { differingPixels, totalPixels, matchPercentage } = verdict
  if (differingPixels != null && totalPixels != null && totalPixels > 0) {
    const percent = Number(((100 * differingPixels) / totalPixels).toFixed(4))
    return `${percent}% of pixels differ (${differingPixels} of ${totalPixels})`
  }
  if (matchPercentage != null)
    return `${Number((100 - matchPercentage).toFixed(4))}% of pixels differ`
  return undefined
}

/**
 * Compares against `<goldensDir>/<goldenKey>.png`, the golden the runner
 * fetched and checked against its pin: the only comparison. A screen that
 * differs, or has no golden, is written to
 * `<runDir>/goldens-out/<goldenKey>.png` for the caller to look at and
 * accept; one with no golden in the directory is unbaselined whatever the
 * device answers. A key whose pin the runner could not fetch (its
 * MISSING_GOLDEN marker) is Blocked with the marker's setup-gap reason
 * before anything is captured: the pin is broken, so the compare cannot
 * stand, and only the row that compares against it is stopped.
 *
 * A Chromium screen with no golden of its own major is compared, under the
 * same masks and allowance, with the nearest older major's
 * (`olderChromiumGolden`), named in `olderGolden`. Inside the allowance it
 * passes. Outside it the screen stays unbaselined, since the browser may have
 * moved it and not the app, with the difference in `detail` and the older
 * golden copied to `<runDir>/goldens-older/`.
 */
export async function compareGoldenInDir(
  inputs: DirCompareInputs
): Promise<VisualVerdict> {
  const { device, runDir, key, golden, goldensDir } = inputs
  const missing = join(goldensDir, `${key}${MISSING_GOLDEN}`)
  if (existsSync(missing))
    throw new BlockedError(readFileSync(missing, 'utf8').trim())
  const exact = join(goldensDir, `${key}.png`)
  const older = existsSync(exact)
    ? undefined
    : olderChromiumGolden(goldensDir, key)
  const expected = older == null ? exact : join(goldensDir, `${older.key}.png`)
  const capture = join(runDir, 'captures', `${key}.png`)
  mkdirSync(dirname(capture), { recursive: true })
  const mask = await expandMasks(golden.mask ?? [], inputs.drawn)
  const has = existsSync(expected)
  const allowed = golden.maxDifferingPercent ?? DEFAULT_MAX_DIFFERING_PERCENT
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
    ...(older == null ? {} : { olderGolden: older }),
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
      thresholdPercentage: 100 - allowed
    })
    // No golden in the directory is unbaselined, whatever the device answered.
    if (!has)
      return writeOut({
        ...read(reply.data),
        verdict: 'unbaselined',
        detail: `no golden for ${key}`
      })
    if (older != null)
      return {
        ...read(reply.data),
        detail: `matched the Chrome ${older.major} golden ${older.key}`
      }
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
    if (older != null) {
      const kept = goldensOlderPath(runDir, older.key)
      mkdirSync(dirname(kept), { recursive: true })
      copyFileSync(expected, kept)
      const verdict = read(data)
      return writeOut({
        ...verdict,
        verdict: 'unbaselined',
        goldenPath: kept,
        detail: `no golden for ${key}; against the Chrome ${older.major} golden ${older.key}, ${differenceOf(verdict) ?? failure.message}, with ${allowed}% allowed`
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
