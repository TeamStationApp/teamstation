import { readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { MaestroDevice } from '../../../core/maestro'
import type { MasonPage } from '../../../core/masonPage'
import {
  checkMotion,
  type MotionPage,
  type MotionReport
} from '../../../core/motion'
import type { HarnessContext } from '../../../core/spec'

/**
 * Every frame the roster sheet draws through a change, read in the page:
 * each named element's box and its opacity as drawn (its own times its
 * ancestors'), and whether it is leaving (under an `aria-hidden` layer).
 */

/** What is sampled: a name for each selector. A selector may match many. */
export type FrameSpec = Record<string, string>

/** One element in one frame. */
export interface Sampled {
  /** The spec's name, then `#` and the element's own name when it matched many. */
  name: string
  x: number
  y: number
  width: number
  height: number
  /** Its opacity as drawn, to two decimals. */
  opacity: number
  /** Under an `aria-hidden` ancestor: drawn, but leaving. */
  leaving: boolean
  /** Its `left` as its own style says, in px, when it has one. */
  left?: number
}

/**
 * An ancestor of the roster's selectors that draws a vertical scrollbar in a
 * frame, and what reaches lowest past its bottom: diagnostic, for a frame in
 * which the selectors narrow by a scrollbar's width.
 */
export interface Scroller {
  /** Its test id, else its tag. */
  name: string
  /** The scrollbar's width, in px. */
  bar: number
  scrollHeight: number
  clientHeight: number
  /** What in it reaches lowest past its bottom, by test id, label or tag. */
  over?: string
  /** How far past its bottom that reaches, in px. */
  by?: number
  /**
   * What holds that, up to the scroller: each one's name, height and
   * overflow, to tell which of them should have clipped it.
   */
  path?: string
}

export interface Frame {
  t: number
  items: Sampled[]
  /** Only in a frame with one. */
  scrollers?: Scroller[]
}

/** The element whose scrolling ancestors each frame reads. */
const SCROLLED = '[data-testid="Roster selectors"]'

/**
 * Starts reading every frame in the page. Runs in the page, so no `?.` or
 * `??` here or in `stopFrames`: sucrase turns them into helpers the page lacks.
 */
function startFrames(spec: FrameSpec, scrolled: string): boolean {
  const page = window as any
  const run: { frames: Frame[]; on: boolean } = { frames: [], on: true }
  page.__rosterFrames = run
  const round = (value: number): number => Math.round(value * 100) / 100
  const drawn = (of: Element): number => {
    let product = 1
    for (let one: Element | null = of; one != null; one = one.parentElement) {
      const { opacity, visibility, display } = getComputedStyle(one)
      product *=
        visibility === 'hidden' || display === 'none' ? 0 : Number(opacity)
    }
    return round(product)
  }
  const nameOf = (one: Element, at: number): string => {
    const own = one.getAttribute('aria-label')
    if (own !== null) return own
    // The first label it draws for itself, not one in a copy fading out
    // inside it (a card's old text as its new text fades in).
    const layer = one.closest('[aria-hidden="true"]')
    const labelled = Array.from(one.querySelectorAll('[aria-label]')).find(
      inner => inner.closest('[aria-hidden="true"]') === layer
    )
    if (labelled !== undefined) {
      const inner = labelled.getAttribute('aria-label')
      if (inner !== null) return inner
    }
    const id = one.getAttribute('data-testid')
    if (id !== null) return id
    return String(at)
  }
  const labelOf = (one: Element): string => {
    const id = one.getAttribute('data-testid')
    if (id !== null) return id
    const label = one.getAttribute('aria-label')
    if (label !== null) return `${one.tagName.toLowerCase()} "${label}"`
    return one.tagName.toLowerCase()
  }
  /** Each ancestor of `scrolled` that draws a vertical scrollbar now. */
  const scrollersNow = (): Scroller[] => {
    const found: Scroller[] = []
    const start = document.querySelector(scrolled)
    if (start === null) return found
    for (
      let one: Element | null = start.parentElement;
      one !== null;
      one = one.parentElement
    ) {
      const box = one as HTMLElement
      const css = getComputedStyle(box)
      const bar =
        box.offsetWidth -
        box.clientWidth -
        Number.parseFloat(css.borderLeftWidth) -
        Number.parseFloat(css.borderRightWidth)
      if (!(bar > 0)) continue
      const bottom = box.getBoundingClientRect().bottom
      let lowest: Element | null = null
      let by = 0
      for (const inner of Array.from(box.querySelectorAll('*'))) {
        const past = inner.getBoundingClientRect().bottom - bottom
        if (past > by) {
          by = past
          lowest = inner
        }
      }
      const path: string[] = []
      for (
        let up: Element | null = lowest === null ? null : lowest.parentElement;
        up !== null && up !== box;
        up = up.parentElement
      ) {
        const held = getComputedStyle(up)
        path.push(
          `${labelOf(up)} h${round(up.getBoundingClientRect().height)} ${held.overflowY}`
        )
      }
      found.push({
        name: labelOf(box),
        bar: round(bar),
        scrollHeight: box.scrollHeight,
        clientHeight: box.clientHeight,
        ...(lowest !== null
          ? { over: labelOf(lowest), by: round(by), path: path.join(' < ') }
          : {})
      })
    }
    return found
  }
  const loop = (): void => {
    if (!run.on) return
    const items: Sampled[] = []
    for (const [name, css] of Object.entries(spec)) {
      const found = Array.from(document.querySelectorAll(css))
      // Elements of one name, as two pills' thumbs, are told apart by order.
      const seen = new Map<string, number>()
      found.forEach((one, at) => {
        const own = nameOf(one, at)
        const had = seen.get(own)
        const times = typeof had === 'number' ? had : 0
        seen.set(own, times + 1)
        const unique = times === 0 ? own : `${own}~${times}`
        const box = one.getBoundingClientRect()
        const { style } = one as HTMLElement
        const left = typeof style === 'object' ? String(style.left) : ''
        items.push({
          name: found.length > 1 ? `${name}#${unique}` : name,
          x: round(box.left),
          y: round(box.top),
          width: round(box.width),
          height: round(box.height),
          opacity: drawn(one),
          leaving: one.closest('[aria-hidden="true"]') != null,
          ...(left.endsWith('px')
            ? { left: round(Number.parseFloat(left)) }
            : {})
        })
      })
    }
    const scrollers = scrollersNow()
    run.frames.push({
      t: round(performance.now()),
      items,
      ...(scrollers.length > 0 ? { scrollers } : {})
    })
    requestAnimationFrame(loop)
  }
  requestAnimationFrame(loop)
  return true
}

/** Stops reading, and answers what was read. Runs in the page. */
function stopFrames(): Frame[] {
  const run = (window as any).__rosterFrames
  run.on = false
  return run.frames
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** `checkMotion`'s reader, on a Mason browser: each script is sent as source. */
function motionPage(m: MaestroDevice): MotionPage {
  return {
    evaluate: async script => {
      const answer = (await m.evalBrowserScript({
        script: `const value = ${script}; return JSON.stringify({ value: value === undefined ? null : value })`
      })) as { data?: unknown }
      if (typeof answer.data !== 'string')
        throw new Error(`The page answered ${JSON.stringify(answer.data)}`)
      return (JSON.parse(answer.data) as { value: unknown }).value
    }
  }
}

/** One element's series across the frames, by name; absent frames are undefined. */
export function seriesOf(
  frames: Frame[],
  name: string
): Array<Sampled | undefined> {
  return frames.map(frame => frame.items.find(item => item.name === name))
}

/** The names sampled in any frame that start with `prefix`. */
export function namesOf(frames: Frame[], prefix: string): string[] {
  return [
    ...new Set(
      frames.flatMap(frame =>
        frame.items
          .map(item => item.name)
          .filter(name => name === prefix || name.startsWith(`${prefix}#`))
      )
    )
  ]
}

/** The frames as lines of text, one for each frame whose readings changed. */
function framesText(label: string, frames: Frame[]): string[] {
  const out = [`${label}: ${frames.length} frames`]
  let last = ''
  const t0 = frames[0]?.t ?? 0
  for (const { t, items, scrollers = [] } of frames) {
    const line = [
      ...items.map(
        one =>
          `${one.name}${one.leaving ? ' (leaving)' : ''} o${one.opacity.toFixed(2)} [${one.x},${one.y} ${one.width}x${one.height}]${one.left == null ? '' : ` left ${one.left}`}`
      ),
      ...scrollers.map(
        one =>
          `SCROLLBAR ${one.name} ${one.bar}px ${one.scrollHeight}/${one.clientHeight}${one.over == null ? '' : ` past bottom: ${one.over} by ${one.by}px, in ${one.path}`}`
      )
    ].join(' | ')
    if (line !== last)
      out.push(`  ${(t - t0).toFixed(0).padStart(5)} ms  ${line}`)
    last = line
  }
  return out
}

/** A log of sampled changes, written whole to `file` after each one. */
export interface FrameLog {
  lines: string[]
  file: string
}

export function frameLog(file: string): FrameLog {
  return { lines: [], file }
}

/**
 * Samples `spec` on every frame from before `act` until `ms` after it, inside
 * `checkMotion`, and logs both. Fails on any motion flag.
 */
export async function sampledChange(
  ctx: HarnessContext,
  { m, web }: { m: MaestroDevice; web: MasonPage },
  log: FrameLog,
  label: string,
  spec: FrameSpec,
  act: () => Promise<unknown>,
  ms = 500
): Promise<{ frames: Frame[]; report: MotionReport }> {
  await web.evaluate(startFrames, spec, SCROLLED)
  let frames: Frame[] = []
  let report: MotionReport
  try {
    report = await checkMotion(
      motionPage(m),
      label,
      async () => {
        await act()
        await sleep(ms)
      },
      { dir: ctx.artifact('motion'), strip: false }
    )
  } finally {
    frames = await web.evaluate(stopFrames).catch(() => [])
    log.lines.push(...framesText(label, frames))
    writeFileSync(log.file, log.lines.join('\n') + '\n')
  }
  const { flags } = report
  log.lines.push(
    `${label}: ${report.frames} motion frames, median ${report.frameMs.median} ms, longest ${report.frameMs.max} ms, ${flags.length} flags${flags.map(flag => `\n  flag ${flag.kind}: ${flag.detail}`).join('')}`
  )
  writeFileSync(log.file, log.lines.join('\n') + '\n')
  expect(
    flags.map(flag => `${flag.kind}: ${flag.detail}`),
    `${label}: motion flags (report ${report.report})`
  ).deep.equals([])
  // The report is read back so a missing file fails here, not in review.
  readFileSync(report.report, 'utf8')
  return { frames, report }
}

/** The largest step a series takes between two frames in which it is drawn. */
export function largestStep(values: Array<number | undefined>): number {
  let most = 0
  for (let at = 1; at < values.length; at++) {
    const [was, now] = [values[at - 1], values[at]]
    if (was != null && now != null) most = Math.max(most, Math.abs(now - was))
  }
  return most
}

/** Fails unless the drawn values only ever go `way`, allowing a reading's rounding. */
export function oneWay(
  values: Array<number | undefined>,
  way: 'up' | 'down',
  what: string
): void {
  const drawn = values.filter((value): value is number => value != null)
  drawn.slice(1).forEach((value, at) => {
    const step = value - drawn[at]
    expect(way === 'up' ? step : -step, `${what} at frame ${at + 1}`).at.least(
      -0.03
    )
  })
}

/** Whether some drawn value lies strictly between `low` and `high`: seen on its way. */
export function onItsWay(
  values: Array<number | undefined>,
  low: number,
  high: number
): boolean {
  return values.some(
    value => value != null && value > low + 0.02 && value < high - 0.02
  )
}
