import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The motion check: samples what a web page draws on every animation frame
 * around a state change, and flags what the UI state animation rule calls a
 * defect (a snap, a jump, a one-frame swap). A spec wraps a state change in
 * `checkMotion`; `motionCli.ts` runs a job file's steps in a local Chrome.
 */

/** One element's box in the viewport, its opacity and how much of it its clipping ancestors show. */
export type Box = [
  x: number,
  y: number,
  w: number,
  h: number,
  opacity: number,
  shown: number
]

export interface MotionFrame {
  /** Milliseconds from the action. */
  t: number
  /** Each sampled element's box, by its track id; an element missing from the page is missing here. */
  boxes: Record<string, Box>
}

export interface MotionTrack {
  /** Its test id, accessible name or own text. */
  label: string
  /** A text leaf: its own size never changes in a transition. */
  text: boolean
}

export interface MotionSamples {
  frames: MotionFrame[]
  tracks: Record<string, MotionTrack>
  viewport: { width: number; height: number }
}

export type FlagKind =
  | 'snap'
  | 'distort'
  | 'backwards'
  | 'pop-in'
  | 'pop-out'
  | 'exit-snap'
  | 'reduced-slide'

export interface MotionFlag {
  kind: FlagKind
  /** The elements, more than one when they jumped together (a scroll or a layout jump). */
  elements: string[]
  /** The frames, by index, and their times from the action. */
  frames: number[]
  times: number[]
  /** The edge or size that moved, and from where to where. */
  edge?: string
  from?: number
  to?: number
  px?: number
  detail: string
}

export interface AnalyzeOptions {
  reducedMotion?: boolean
  /** A move between two frames larger than this is a jump unless the frames around it move the same way. */
  jumpPx?: number
  /** Labels whose enter had frames, from earlier checks of the same session. */
  entered?: Set<string>
  /** Elements whose flags are known and accepted elsewhere (a label, or a pattern): a flag naming only these is dropped. */
  ignore?: Array<string | RegExp>
}

const OPAQUE = 0.95
const GONE = 0.02
const EDGES = ['left', 'top', 'right', 'bottom'] as const
type Edge = (typeof EDGES)[number]

function edgeOf(b: Box, e: Edge): number {
  if (e === 'left') return b[0]
  if (e === 'top') return b[1]
  if (e === 'right') return b[0] + b[2]
  return b[1] + b[3]
}

function inViewport(b: Box, v: MotionSamples['viewport']): boolean {
  return b[0] < v.width && b[0] + b[2] > 0 && b[1] < v.height && b[1] + b[3] > 0
}

/** Drawn and in the viewport, whatever its opacity. */
function seen(b: Box | undefined, v: MotionSamples['viewport']): b is Box {
  return (
    b !== undefined &&
    b[4] > GONE &&
    b[5] > 0 &&
    b[2] * b[3] > 0 &&
    inViewport(b, v)
  )
}

/** Drawn whole, at full strength, in the viewport. */
function full(b: Box | undefined, v: MotionSamples['viewport']): b is Box {
  return seen(b, v) && b[4] >= OPAQUE && b[5] >= 0.9
}

const round = (n: number): number => Math.round(n * 10) / 10

/** Every flag in one action's samples. */
export function analyzeMotion(
  s: MotionSamples,
  opts: AnalyzeOptions = {}
): MotionFlag[] {
  const jump = opts.jumpPx ?? 8
  const v = s.viewport
  const flags: MotionFlag[] = []
  const ts = s.frames.map(f => Math.round(f.t))
  for (const [id, track] of Object.entries(s.tracks)) {
    const series: Array<Box | undefined> = s.frames.map(
      f => f.boxes[id] as Box | undefined
    )
    const present = series.flatMap((b, i) => (b !== undefined ? [i] : []))
    if (present.length === 0) continue
    // A frame index from `present` or a run of drawn frames: its box is there.
    const box = (k: number): Box => series[k]!
    const first = box(present[0])
    const last = box(present[present.length - 1])
    const name = track.label

    // Appearing or leaving whole, at full strength, between two frames.
    let fadedIn = 0
    for (let i = 1; i < series.length; i++) {
      const a = series[i - 1]
      const b = series[i]
      // Drawn but off the viewport or clipped, and moving into view: a move, which the jump checks judge.
      const hidden = (x: Box | undefined, y: Box | undefined): boolean =>
        x !== undefined &&
        y !== undefined &&
        x[4] > GONE &&
        (x[5] === 0 || !inViewport(x, v)) &&
        Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) > jump
      const wasOff = hidden(a, b)
      if (!seen(a, v) && full(b, v) && !wasOff) {
        flags.push({
          kind: 'pop-in',
          elements: [name],
          frames: [i - 1, i],
          times: [ts[i - 1], ts[i]],
          detail: `${name} appeared at full opacity in one frame`
        })
      } else if (!seen(a, v) && seen(b, v)) fadedIn = i
      const goesOff = hidden(b, a)
      if (full(a, v) && !seen(b, v) && !goesOff) {
        const kind = opts.entered?.has(name) === true ? 'exit-snap' : 'pop-out'
        flags.push({
          kind,
          elements: [name],
          frames: [i - 1, i],
          times: [ts[i - 1], ts[i]],
          detail:
            kind === 'exit-snap'
              ? `${name} left in one frame, though its enter had frames`
              : `${name} left at full opacity in one frame`
        })
      }
    }
    if (fadedIn > 0 && opts.entered !== undefined) opts.entered.add(name)

    let backwards = false
    for (const edge of EDGES) {
      const start = edgeOf(first, edge)
      const end = edgeOf(last, edge)
      // Moving away from where it ends, past where it started (a curve run backwards).
      if (Math.abs(end - start) > jump) {
        const dir = Math.sign(end - start)
        const i = present.find(
          k =>
            (start - edgeOf(box(k), edge)) * dir > jump &&
            (seen(series[k], v) || seen(first, v))
        )
        if (i !== undefined) {
          const at = edgeOf(box(i), edge)
          if (!backwards)
            flags.push({
              kind: 'backwards',
              elements: [name],
              frames: [i],
              times: [ts[i]],
              edge,
              from: round(start),
              to: round(at),
              px: round(Math.abs(at - start)),
              detail: `${name}'s ${edge} went ${round(Math.abs(at - start))} px the wrong way (${round(start)} → ${round(at)}, ending at ${round(end)})`
            })
          backwards = true
          continue
        }
      }
      for (let i = 1; i < series.length; i++) {
        const a = series[i - 1]
        const b = series[i]
        if (a === undefined || b === undefined || !(seen(a, v) || seen(b, v)))
          continue
        const d = edgeOf(b, edge) - edgeOf(a, edge)
        if (Math.abs(d) <= jump) continue
        const step = (k: number): number | undefined => {
          const p = series[k - 1]
          const q = series[k]
          return p !== undefined && q !== undefined
            ? edgeOf(q, edge) - edgeOf(p, edge)
            : undefined
        }
        const same = (x: number | undefined): boolean =>
          x !== undefined && Math.abs(x) > 0.5 && Math.sign(x) === Math.sign(d)
        if (same(step(i - 1)) || same(step(i + 1))) continue
        // With Reduce Motion a move is expected inside a cross-fade, while faded.
        if (opts.reducedMotion === true && (a[4] < OPAQUE || b[4] < OPAQUE))
          continue
        flags.push({
          kind: 'snap',
          elements: [name],
          frames: [i - 1, i],
          times: [ts[i - 1], ts[i]],
          edge,
          from: round(edgeOf(a, edge)),
          to: round(edgeOf(b, edge)),
          px: round(Math.abs(d)),
          detail: `${name}'s ${edge} jumped ${round(Math.abs(d))} px in one frame`
        })
      }
    }

    // A text leaf drawn at a size it has neither before nor after: squashed or stretched.
    if (track.text) {
      for (const k of [2, 3] as const) {
        const i = present.find(j => {
          const b = box(j)
          return (
            seen(b, v) &&
            Math.abs(b[k] - first[k]) > jump &&
            Math.abs(b[k] - last[k]) > jump
          )
        })
        if (i === undefined) continue
        const dim = k === 2 ? 'width' : 'height'
        flags.push({
          kind: 'distort',
          elements: [name],
          frames: [i],
          times: [ts[i]],
          edge: dim,
          from: round(first[k]),
          to: round(box(i)[k]),
          px: round(Math.abs(box(i)[k] - last[k])),
          detail: `${name} drawn ${round(box(i)[k])} px in ${dim}, settled at ${round(first[k])} before and ${round(last[k])} after`
        })
      }
    }

    // With Reduce Motion, a move at full strength is a slide where a cross-fade belongs.
    if (opts.reducedMotion === true) {
      for (const edge of ['top', 'left'] as const) {
        let run: number[] = []
        for (let i = 0; i <= series.length; i++) {
          const b = series[i]
          if (
            b !== undefined &&
            full(b, v) &&
            (run.length === 0 ||
              edgeOf(b, edge) !== edgeOf(box(run[run.length - 1]), edge))
          )
            run.push(i)
          else {
            const moved =
              run.length >= 3
                ? Math.abs(
                    edgeOf(box(run[run.length - 1]), edge) -
                      edgeOf(box(run[0]), edge)
                  )
                : 0
            if (moved > 40) {
              flags.push({
                kind: 'reduced-slide',
                elements: [name],
                frames: [run[0], run[run.length - 1]],
                times: [ts[run[0]], ts[run[run.length - 1]]],
                edge,
                px: round(moved),
                detail: `${name} slid ${round(moved)} px at full opacity over ${run.length} frames with Reduce Motion on`
              })
              break
            }
            run = b !== undefined && full(b, v) ? [i] : []
          }
        }
      }
    }
  }
  const ignored = (label: string): boolean =>
    (opts.ignore ?? []).some(p =>
      typeof p === 'string' ? p === label : p.test(label)
    )
  return groupFlags(flags).filter(f => !f.elements.every(ignored))
}

/** One flag for elements that jumped the same way in the same frame (a scroll or a section's jump). */
function groupFlags(flags: MotionFlag[]): MotionFlag[] {
  const out: MotionFlag[] = []
  const byKey = new Map<string, MotionFlag>()
  for (const f of flags) {
    if (f.kind !== 'snap' || f.from === undefined || f.to === undefined) {
      out.push(f)
      continue
    }
    const key = `${f.frames.join(',')}:${f.edge === 'left' || f.edge === 'right' ? 'x' : 'y'}:${Math.round(f.to - f.from)}`
    const g = byKey.get(key)
    if (g === undefined) {
      const copy = { ...f, elements: [...f.elements] }
      byKey.set(key, copy)
      out.push(copy)
    } else if (!g.elements.includes(f.elements[0]))
      g.elements.push(f.elements[0])
  }
  for (const g of byKey.values()) {
    if (g.elements.length > 1) {
      const names =
        g.elements.slice(0, 5).join(', ') +
        (g.elements.length > 5 ? ` and ${g.elements.length - 5} more` : '')
      g.detail = `${g.elements.length} elements (${names}) jumped ${g.px} px together in one frame (${g.from} → ${g.to})`
    }
  }
  return out
}

/**
 * The page's sampler: installed with `evaluate`, it records every named
 * element (a text leaf, a test id, an accessible name, a role) on each
 * animation frame until `__motion.stop()`.
 */
export const SAMPLER = `(() => {
  const ROLES = new Set(['button', 'switch', 'checkbox', 'heading', 'dialog', 'link', 'progressbar', 'img', 'alert', 'tab'])
  const ids = new WeakMap()
  const tracks = {}
  const frames = []
  let next = 0, running = true, last = '', lastChange = performance.now()
  const labelOf = el => {
    const own = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join('').replace(/\\s+/g, ' ').trim()
    const named = el.getAttribute('data-testid') || el.getAttribute('aria-label')
    const role = el.getAttribute('role')
    if (named) return [named.slice(0, 80), false]
    if (own) return [own.slice(0, 80), el.children.length === 0]
    if (role && ROLES.has(role)) return ['[' + role + ']', false]
    return null
  }
  const labels = new WeakMap()
  const sample = () => {
    const began = performance.now()
    const vw = innerWidth, vh = innerHeight
    const opacity = new Map(), clip = new Map()
    const styleOf = el => getComputedStyle(el)
    const opacityOf = el => {
      if (!el || el === document.documentElement) return 1
      if (opacity.has(el)) return opacity.get(el)
      const s = styleOf(el)
      const o = (s.visibility === 'hidden' ? 0 : Number(s.opacity)) * opacityOf(el.parentElement)
      opacity.set(el, o)
      return o
    }
    // The rectangle its overflow-clipping ancestors leave it.
    const clipOf = el => {
      if (!el || el === document.documentElement || el === document.body) return [-1e9, -1e9, 1e9, 1e9]
      if (clip.has(el)) return clip.get(el)
      let c = clipOf(el.parentElement)
      const s = styleOf(el)
      if (s.overflow !== 'visible' || s.overflowX !== 'visible' || s.overflowY !== 'visible') {
        const r = el.getBoundingClientRect()
        c = [Math.max(c[0], r.left), Math.max(c[1], r.top), Math.min(c[2], r.right), Math.min(c[3], r.bottom)]
      }
      clip.set(el, c)
      return c
    }
    const boxes = {}
    const seen = new Set()
    const unmatched = []
    for (const el of document.body.querySelectorAll('*')) {
      let named = labels.get(el)
      if (named === undefined) { named = labelOf(el); labels.set(el, named) }
      if (!named) continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      const c = clipOf(el.parentElement)
      const w = Math.max(0, Math.min(c[2], r.right) - Math.max(c[0], r.left))
      const h = Math.max(0, Math.min(c[3], r.bottom) - Math.max(c[1], r.top))
      const box = [r.left, r.top, r.width, r.height, opacityOf(el), r.width * r.height ? (w * h) / (r.width * r.height) : 0].map(n => Math.round(n * 100) / 100)
      let id = ids.get(el)
      if (id === undefined) { unmatched.push([el, named, box]); continue }
      seen.add(id)
      boxes[id] = box
    }
    // A new node with the label of a track that just left takes that track (a leaving copy, a re-render).
    const prev = frames.length ? frames[frames.length - 1].boxes : {}
    for (const [el, named, box] of unmatched) {
      let id
      let best = Infinity
      for (const k of Object.keys(prev)) {
        if (seen.has(k) || tracks[k].label !== named[0]) continue
        const d = Math.abs(prev[k][0] - box[0]) + Math.abs(prev[k][1] - box[1])
        if (d < best) { best = d; id = k }
      }
      if (id === undefined) { id = String(next++); tracks[id] = { label: named[0], text: named[1] } }
      ids.set(el, id)
      seen.add(id)
      boxes[id] = box
    }
    const now = performance.now()
    const key = JSON.stringify(boxes)
    if (key !== last) { last = key; lastChange = now }
    frames.push({ t: now, boxes, cost: Math.round(now - began) })
    // The viewport is read last so a resize during the frame still counts.
    window.__motion.viewport = { width: vw, height: vh }
  }
  const loop = () => { if (!running) return; sample(); requestAnimationFrame(loop) }
  window.__motion = {
    tracks, frames, viewport: { width: innerWidth, height: innerHeight },
    quietFor: () => performance.now() - lastChange,
    now: () => performance.now(),
    stop: () => { running = false; sample(); return { frames, tracks, viewport: window.__motion.viewport } }
  }
  requestAnimationFrame(loop)
})()`

/** What `checkMotion` needs of a puppeteer page, so a unit test can stand in for one. */
export interface MotionPage {
  evaluate: (script: string) => Promise<unknown>
  createCDPSession?: () => Promise<CdpLike>
  browser?: () => { newPage: () => Promise<StripPage> }
}

interface CdpLike {
  on: (
    event: string,
    cb: (e: {
      data: string
      sessionId: number
      metadata: { timestamp?: number }
    }) => void
  ) => unknown
  send: (method: string, params?: object) => Promise<unknown>
  detach: () => Promise<unknown>
}

interface StripPage {
  setContent: (html: string) => Promise<unknown>
  screenshot: (opts: { path: string; fullPage: boolean }) => Promise<unknown>
  close: () => Promise<unknown>
}

export interface CheckOptions extends AnalyzeOptions {
  /** Where the report and its frame strips go. */
  dir: string
  /** Settled once nothing sampled changed for this long after the action (ms). */
  quietMs?: number
  /** Gives up waiting to settle after this long (ms). */
  maxMs?: number
  /** Keep screencast frames and draw a strip for each flag (default true). */
  strip?: boolean
  /** Throw a MotionError when anything is flagged (default false). */
  strict?: boolean
}

export interface MotionReport {
  label: string
  reducedMotion: boolean
  frames: number
  /** Milliseconds between frames: the median and the longest. */
  frameMs: { median: number; max: number }
  flags: MotionFlag[]
  report: string
  strip?: string
}

export class MotionError extends Error {
  constructor(readonly report: MotionReport) {
    super(
      `motion check "${report.label}": ${report.flags.length} flag(s): ${report.flags.map(f => f.detail).join('; ')} (report ${report.report})`
    )
  }
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export function fileSafe(label: string): string {
  const name = label
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
  return name === '' ? 'motion' : name
}

/**
 * Samples the page from just before `act` until it settles, analyzes the
 * frames and writes `<dir>/<label>.json` (and a frame strip when flagged).
 */
export async function checkMotion(
  page: MotionPage,
  label: string,
  act: () => Promise<unknown>,
  opts: CheckOptions
): Promise<MotionReport> {
  const quietMs = opts.quietMs ?? 600
  const maxMs = opts.maxMs ?? 6000
  mkdirSync(opts.dir, { recursive: true })
  const shots: Array<{ t: number; data: string }> = []
  let cdp: CdpLike | undefined
  if (opts.strip !== false && page.createCDPSession !== undefined) {
    cdp = await page.createCDPSession()
    cdp.on('Page.screencastFrame', e => {
      shots.push({ t: (e.metadata.timestamp ?? 0) * 1000, data: e.data })
      cdp
        ?.send('Page.screencastFrameAck', { sessionId: e.sessionId })
        .catch(() => undefined)
    })
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 70,
      maxWidth: 480,
      everyNthFrame: 1
    })
  }
  await page.evaluate(SAMPLER)
  // A few frames before the action, so the first sampled frame is the state before it.
  for (
    let i = 0;
    i < 100 &&
    ((await page.evaluate('window.__motion.frames.length')) as number) < 3;
    i++
  )
    await sleep(20)
  // The action's time on the page's clock and on the wall clock (the screencast's).
  const at = (await page.evaluate('performance.now()')) as number
  const wallAt = Date.now()
  await act()
  const started = Date.now()
  await sleep(50)
  while (Date.now() - started < maxMs) {
    const quiet = (await page.evaluate('window.__motion.quietFor()')) as number
    if (quiet >= quietMs) break
    await sleep(50)
  }
  const raw = (await page.evaluate('window.__motion.stop()')) as MotionSamples
  if (cdp !== undefined) {
    await cdp.send('Page.stopScreencast').catch(() => undefined)
    await cdp.detach().catch(() => undefined)
  }
  const samples: MotionSamples = {
    ...raw,
    frames: raw.frames.map(f => ({ ...f, t: f.t - at }))
  }
  const flags = analyzeMotion(samples, opts)
  const gaps = samples.frames
    .slice(1)
    .map((f, i) => f.t - samples.frames[i].t)
    .sort((a, b) => a - b)
  const name = fileSafe(label)
  const report: MotionReport = {
    label,
    reducedMotion: Boolean(opts.reducedMotion),
    frames: samples.frames.length,
    frameMs: {
      median: round(gaps[Math.floor(gaps.length / 2)] ?? 0),
      max: round(gaps[gaps.length - 1] ?? 0)
    },
    flags,
    report: join(opts.dir, `${name}.json`)
  }
  if (flags.length > 0 && shots.length > 0 && page.browser !== undefined) {
    report.strip = join(opts.dir, `${name}-strip.png`)
    await drawStrip(
      page.browser(),
      report.strip,
      stripFrames(shots, wallAt, flags),
      label
    ).catch(() => {
      report.strip = undefined
    })
  }
  writeFileSync(
    report.report,
    JSON.stringify({ ...report, samples }, null, 1) + '\n'
  )
  if (opts.strict === true && flags.length > 0) throw new MotionError(report)
  return report
}

/** The screencast frames around each flag: the one before it, and the two after. */
export function stripFrames(
  shots: Array<{ t: number; data: string }>,
  wallAt: number,
  flags: MotionFlag[],
  limit = 8
): Array<{ ms: number; data: string }> {
  const rel = shots.map(s => ({ ms: Math.round(s.t - wallAt), data: s.data }))
  const keep = new Set<number>()
  for (const f of flags) {
    const t = f.times[0]
    const after = rel.findIndex(s => s.ms > t)
    const i = after === -1 ? rel.length - 1 : after
    for (const k of [i - 1, i, i + 1]) if (k >= 0 && k < rel.length) keep.add(k)
    if (keep.size >= limit) break
  }
  return [...keep]
    .sort((a, b) => a - b)
    .slice(0, limit)
    .map(k => rel[k])
}

async function drawStrip(
  browser: { newPage: () => Promise<StripPage> },
  file: string,
  frames: Array<{ ms: number; data: string }>,
  label: string
): Promise<void> {
  const page = await browser.newPage()
  try {
    const cells = frames
      .map(
        f =>
          `<figure><img src="data:image/jpeg;base64,${f.data}"><figcaption>${f.ms} ms</figcaption></figure>`
      )
      .join('')
    const esc = label.replace(/[<&]/g, c => (c === '<' ? '&lt;' : '&amp;'))
    await page.setContent(
      `<html><body style="margin:0;font:12px sans-serif;background:#fff"><div style="padding:4px">${esc}</div><div style="display:flex;gap:4px;align-items:flex-start">${cells}</div><style>figure{margin:0}img{display:block;max-width:240px;border:1px solid #888}</style></body></html>`
    )
    await page.screenshot({ path: file, fullPage: true })
  } finally {
    await page.close().catch(() => undefined)
  }
}
