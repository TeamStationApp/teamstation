import { readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { MaestroDevice } from '../../../core/maestro'
import type { MasonPage } from '../../../core/masonPage'
import {
  type Box,
  checkMotion,
  type MotionFlag,
  type MotionPage,
  type MotionReport,
  type MotionSamples,
  seriesOf
} from '../../../core/motion'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { openScoringField } from '../runners/runnerField'

/**
 * The Undo strip on the scoring deck eases between live and disabled, and
 * its words cross-fade in place, on `coach-game`'s empty book. In a browser
 * every animation frame around three taps is sampled: a Ball on a strip with
 * nothing to undo, a Called Strike, which changes words alone, and the Undo
 * that leaves nothing. Then the words themselves are followed through changes
 * that come during a fade, and, in a narrow window, through changes to a line
 * too long for the strip that has travelled. On an iPhone the same taps, and a
 * travelled line that is replaced, are recorded.
 */

const PRIMARY = 'scoring-control-label'
const SECONDARY = 'scoring-undo-description'
const NOTHING = 'Nothing to undo'
/** The strip's accessible name, in every state it has. */
const STRIP = /^(Undo .+|Nothing to undo)$/
/** The most a box of the strip may move, in pixels. */
const STILL = 1

/** What `checkMotion` needs of a page, of a Mason browser: each script is sent as source. */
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

/** One frame of the strip: its opacity, and that of its first line's words within it. */
interface StripFrame {
  t: number
  strip: number
  words: Record<string, number>
}

interface StripMotion {
  frames: StripFrame[]
  /** Names of everything drawn inside the strip. */
  names: Set<string>
  /** The furthest any one of its boxes moved, in pixels, and which. */
  moved: { px: number; name: string }
}

const inside = (box: Box, strip: Box): boolean =>
  box[0] >= strip[0] - STILL &&
  box[1] >= strip[1] - STILL &&
  box[0] + box[2] <= strip[0] + strip[2] + STILL &&
  box[1] + box[3] <= strip[1] + strip[3] + STILL

/** How far the edges of these boxes spread, at the widest edge. */
function spread(boxes: Box[], sides = [0, 1, 2, 3]): number {
  const edges = boxes.map(b => [b[0], b[1], b[0] + b[2], b[1] + b[3]])
  return Math.max(
    0,
    ...sides.map(
      side =>
        Math.max(...edges.map(e => e[side])) -
        Math.min(...edges.map(e => e[side]))
    )
  )
}

/** What a check sampled of the strip alone: players on the field move on a pitch. */
function stripMotion(samples: MotionSamples): StripMotion {
  const all = [...seriesOf(samples)].map(([id, boxes]) => ({
    track: samples.tracks[id],
    boxes
  }))
  const strips = all.filter(one => STRIP.test(one.track.label))
  const at = strips
    .flatMap(one => one.boxes)
    .find((box): box is Box => box !== undefined)
  if (at == null) throw new Error('The strip was not sampled')
  const parts = all.filter(one => {
    const boxes = one.boxes.filter((box): box is Box => box !== undefined)
    return boxes.length > 0 && boxes.every(box => inside(box, at))
  })
  // The words of the first line: named while they are the line's own, by
  // their text alone once they are leaving.
  const lines = parts.filter(one => one.track.label === PRIMARY)
  const said = new Set(lines.map(one => one.track.content ?? ''))
  const frames = samples.frames.map((frame, i) => {
    const strip = Math.max(...strips.map(one => one.boxes[i]?.[4] ?? 0))
    const words: Record<string, number> = {}
    for (const text of said) {
      const strengths = parts
        .filter(
          one =>
            (one.track.label === PRIMARY && one.track.content === text) ||
            (one.track.label === text && one.track.text)
        )
        .map(one => one.boxes[i]?.[4] ?? 0)
      words[text] = Math.max(0, ...strengths) / strip
    }
    return { t: frame.t, strip, words }
  })
  let moved = { px: 0, name: '' }
  const note = (px: number, name: string): void => {
    if (px > moved.px) moved = { px, name }
  }
  // A line with no words has a box of no height, which draws nothing.
  const drawn = (of: typeof all): Box[] =>
    of
      .flatMap(one => one.boxes)
      .filter((box): box is Box => box !== undefined && box[2] * box[3] > 0)
  // A box around words is as wide as they are, so its right edge is theirs.
  for (const part of parts)
    note(spread(drawn([part]), [0, 1, 3]), part.track.label)
  note(spread(drawn(strips)), 'the strip')
  // Words that take a line's place rest where the ones before them did.
  for (const testID of [PRIMARY, SECONDARY])
    note(
      spread(drawn(parts.filter(one => one.track.label === testID)), [0, 1]),
      testID
    )
  return { frames, names: new Set(parts.map(one => one.track.label)), moved }
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const between = (value: number, low: number, high: number): boolean =>
  value > low + 0.005 && value < high - 0.005

/** Fails unless `values` only ever go `way`. */
function oneWay(values: number[], way: 'up' | 'down', what: string): void {
  values.slice(1).forEach((value, i) => {
    const step = value - values[i]
    // Values are read to two decimals.
    expect(way === 'up' ? step : -step, `${what} at frame ${i + 1}`).at.least(
      -0.03
    )
  })
}

/**
 * Whether a flag is only of the size of a view around a line's words, which
 * draws nothing itself: as wide as the words, and of no height without any.
 * Its left and top edges are the line's own, and must stay.
 */
const fitsWords = (name: string, flag: MotionFlag): boolean =>
  [PRIMARY, SECONDARY].some(
    testID => name === `${testID}-motion` || name === `${testID}-viewport`
  ) &&
  (flag.edge === 'right' || flag.edge === 'bottom')

/** What one tap may change: the strip's strength and its first line's words. */
interface Change {
  strip: 'up' | 'down' | 'still'
  from: string
  to: string
}

function judge(
  label: string,
  report: MotionReport,
  motion: StripMotion,
  change: Change
): void {
  const { frames, names, moved } = motion
  expect(report.changed, `${label}: something changed`).equals(true)
  const strengths = frames.map(frame => frame.strip)
  if (change.strip === 'still')
    expect(new Set(strengths), `${label}: strength`).deep.equals(new Set([1]))
  else {
    oneWay(strengths, change.strip, `${label}: the strip's opacity`)
    expect([strengths[0], strengths.at(-1)], `${label}: at rest`).deep.equals(
      change.strip === 'up' ? [0.5, 1] : [1, 0.5]
    )
    expect(
      new Set(strengths.filter(value => between(value, 0.5, 1))).size,
      `${label}: opacities on the way`
    ).at.least(2)
  }
  const arriving = frames.map(frame => frame.words[change.to])
  const leaving = frames.map(frame => frame.words[change.from])
  oneWay(arriving, 'up', `${label}: "${change.to}"`)
  oneWay(leaving, 'down', `${label}: "${change.from}"`)
  expect(arriving.at(-1), `${label}: "${change.to}" at rest`).closeTo(1, 0.03)
  expect(leaving.at(-1), `${label}: "${change.from}" gone`).equals(0)
  for (const [words, values] of [
    [change.to, arriving],
    [change.from, leaving]
  ] as const)
    expect(
      values.some(value => between(value, 0, 1)),
      `${label}: "${words}" is drawn on its way`
    ).equals(true)
  expect(moved.px, `${label}: ${moved.name} stays where it is`).at.most(STILL)
  expect(
    report.flags
      .filter(flag => ['snap', 'backwards', 'distort'].includes(flag.kind))
      .filter(flag =>
        flag.elements.some(name => names.has(name) && !fitsWords(name, flag))
      )
      .map(flag => flag.detail),
    `${label}: flags`
  ).deep.equals([])
}

/** Words the strip draws in one frame, on either line. */
interface Drawn {
  text: string
  /** Whether they are their line's own, rather than leaving it. */
  own: boolean
  /** Their opacity within the strip. */
  opacity: number
  x: number
  y: number
}

interface WordsFrame {
  t: number
  /** The strip's accessible name. */
  name: string
  /** Whether the held-open history is on the page. */
  history: boolean
  words: Drawn[]
  /** What was clicked right after this frame was read. */
  clicked?: string
}

/** A click in the page, on a frame a tap from outside could not hit. */
interface Click {
  /** The control's label, or `Undo` for the strip. */
  label: string
  /** Waits this long after the click before (ms). */
  after: number
  /** Waits for the first line's own words to be partly drawn. */
  midFade?: boolean
}

/** The speed long words travel at, in pixels a second (`undoTickerTiming`). */
const TRAVEL_SPEED = 24
/** Opacities are read to two decimals. */
const READING = 0.03

/** Reads the strip on every frame from now on, clicking as `clicks` says. */
function startWords(
  clicks: Click[],
  testIDs: string[],
  names: string
): boolean {
  const page = window as any
  const run: { frames: WordsFrame[]; clicks: number; on: boolean } = {
    frames: [],
    clicks: 0,
    on: true
  }
  page.__stripWords = run
  const isStrip = new RegExp(names)
  const strip = (): HTMLElement =>
    Array.from(document.querySelectorAll<HTMLElement>('[aria-label]')).find(
      one => isStrip.test(one.getAttribute('aria-label')!)
    )!
  const strength = (of: Element, within: Element): number => {
    let product = 1
    for (let one: Element = of; one !== within; one = one.parentElement!) {
      const { opacity, visibility } = getComputedStyle(one)
      product *= visibility === 'hidden' ? 0 : Number(opacity)
    }
    return Math.round(product * 100) / 100
  }
  let last = performance.now()
  const loop = (): void => {
    if (!run.on) return
    const at = strip()
    const now = performance.now()
    const frame: WordsFrame = {
      t: now,
      name: at.getAttribute('aria-label')!,
      history:
        document.querySelector('[data-testid="scoring-tag-history"]') != null,
      words: []
    }
    // Everything drawn in a line, by the line's own words beside it.
    const lines = testIDs.map(id => at.querySelector(`[data-testid="${id}"]`)!)
    for (const one of Array.from(at.querySelectorAll('*'))) {
      const text = one.textContent!
      if (one.children.length > 0 || text.trim() === '') continue
      const box = one.getBoundingClientRect()
      const own = lines.includes(one)
      // The strip's own "UNDO" is no words of a line.
      if (!own && one.closest('[aria-hidden="true"]') == null) continue
      frame.words.push({
        text,
        own,
        opacity: strength(one, at),
        x: Math.round(box.left * 100) / 100,
        y: Math.round(box.top * 100) / 100
      })
    }
    run.frames.push(frame)
    const next = clicks[run.clicks]
    if (next != null) {
      const first = frame.words.find(
        one => one.own && one.text === lines[0].textContent
      )
      const partly = first != null && first.opacity > 0.1 && first.opacity < 0.9
      const control =
        next.label === 'Undo'
          ? at
          : document.querySelector<HTMLElement>(`[aria-label="${next.label}"]`)!
      // Right after a walk the pitches wait for the runners.
      const live =
        control.getAttribute('aria-disabled') !== 'true' &&
        !(control as HTMLButtonElement).disabled
      if (
        live &&
        now - last >= next.after &&
        (next.midFade !== true || partly)
      ) {
        control.click()
        frame.clicked = next.label
        run.clicks++
        last = now
      }
    }
    requestAnimationFrame(loop)
  }
  requestAnimationFrame(loop)
  return true
}

/**
 * Fails unless words go on, from each frame to the next, from where they are:
 * drawn once, moving no faster than long words travel, still while they leave
 * their line, fading in while they are its own and out once they are not, and
 * neither coming nor going while they show.
 */
function wordsGoOn(label: string, frames: WordsFrame[]): void {
  const texts = new Set(frames.flatMap(one => one.words.map(word => word.text)))
  for (const text of texts) {
    let was: Drawn | undefined
    frames.forEach((frame, i) => {
      const found = frame.words.filter(one => one.text === text)
      const what = `${label}: "${text}" at frame ${i}`
      expect(found.length, `${what}, times drawn`).at.most(1)
      const now = found.at(0)
      if (i > 0 && was == null && now != null)
        expect(now.opacity, `${what}, as it comes`).below(0.95)
      if (was != null && now == null)
        expect(was.opacity, `${what}, as it goes`).at.most(READING)
      if (was != null && now != null) {
        const step = now.opacity - was.opacity
        expect(now.own ? step : -step, `${what}, its opacity's step`).at.least(
          -READING
        )
        const far = (TRAVEL_SPEED * (frame.t - frames[i - 1].t)) / 1000
        expect(Math.abs(now.x - was.x), `${what}, its move`).at.most(
          now.own ? STILL + far : STILL
        )
        expect(Math.abs(now.y - was.y), `${what}, its move down`).at.most(STILL)
      }
      was = now
    })
  }
  expect(
    frames.at(-1)!.words.filter(one => !one.own),
    `${label}: words left behind`
  ).deep.equals([])
  for (const word of frames.at(-1)!.words)
    expect(word.opacity, `${label}: "${word.text}" at rest`).equals(1)
}

/** The strip's words as `frames` drew them, one line for each different frame. */
function wordLines(label: string, frames: WordsFrame[]): string[] {
  const out = [`${label}: ${frames.length} frames`]
  let last = ''
  for (const { t, words, history, clicked } of frames) {
    const drawn = words
      .map(
        one =>
          `"${one.text}" ${one.opacity.toFixed(2)} x ${one.x.toFixed(2)}${one.own ? '' : ' (leaving)'}`
      )
      .concat(history ? ['history open'] : [])
      .concat(clicked == null ? [] : [`then ${clicked} clicked`])
      .join('  ')
    if (drawn !== last)
      out.push(`  ${(t - frames[0].t).toFixed(0).padStart(5)} ms  ${drawn}`)
    last = drawn
  }
  return out
}

/** Follows the strip's words, and logs every frame of them. */
function wordsFollower(
  ctx: HarnessContext,
  web: MasonPage,
  log: string[]
): (
  label: string,
  clicks: Click[],
  act?: () => Promise<unknown>
) => Promise<WordsFrame[]> {
  return async (label, clicks, act) => {
    await web.evaluate(startWords, clicks, [PRIMARY, SECONDARY], STRIP.source)
    await act?.()
    await web
      .waitFor(
        (count: number) => (window as any).__stripWords.clicks === count,
        { timeout: 15000 },
        clicks.length
      )
      // Too few clicks are for the caller to judge.
      .catch(() => undefined)
    // Past the longest fade, and the end of what has faded.
    await sleep(1000)
    const frames = await web.evaluate((): WordsFrame[] => {
      const run = (window as any).__stripWords
      run.on = false
      return run.frames
    })
    log.push(...wordLines(label, frames))
    writeFileSync(ctx.artifact('strip-frames.txt'), log.join('\n') + '\n')
    return frames
  }
}

/** The frame in which `label` was clicked, the `nth` time, by its index. */
function clickOf(frames: WordsFrame[], label: string, nth = 0): number {
  const at = frames.flatMap((one, i) => (one.clicked === label ? [i] : []))
  expect(at.length, `clicks on ${label}`).above(nth)
  return at[nth]
}

const ownOn = (frame: WordsFrame, line: 0 | 1): Drawn | undefined =>
  frame.words.filter(one => one.own).at(line)

interface StripPage {
  m: MaestroDevice
  web: MasonPage
  tap: (label: string) => Promise<void>
  ready: (label: string) => Promise<void>
  close: () => Promise<void>
}

/** Opens `game`'s scoring screen, as its scorekeeper, in a window of `size`. */
async function openStrip(
  ctx: HarnessContext,
  game: string,
  size: { width: number; height: number }
): Promise<StripPage> {
  await clearSignInLimits(ctx)
  const { m, web, close } = await ctx.browser(size)
  await m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn('scorekeeper', m)
  await m.openLink({ link: `${ctx.stack.origin}/games/${game}/score` })
  const enabled = (label: string): string =>
    `[aria-label="${label}"]:not([aria-disabled="true"]):not(:disabled)`
  return {
    m,
    web,
    close,
    tap: async label => {
      await m.tapOn({ css: enabled(label), timeout: 30000 })
    },
    ready: async label => {
      await m.assertVisible({ css: enabled(label), timeout: 60000 })
    }
  }
}

async function sampled(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('coach-game')
  const log: string[] = []
  const strip = await openStrip(ctx, world.ids.game, {
    width: 430,
    height: 932
  })
  const { m, tap, ready } = strip
  const page = motionPage(m)
  const check = async (
    label: string,
    control: string,
    change: Change
  ): Promise<void> => {
    await ready(control)
    const report = await checkMotion(
      page,
      label,
      async () => {
        await tap(control)
      },
      { dir: ctx.artifact('motion'), strip: false }
    )
    const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
      samples: MotionSamples
    }
    const motion = stripMotion(samples)
    let last = ''
    log.push(
      `${label}: ${report.frames} frames, median ${report.frameMs.median} ms, longest ${report.frameMs.max} ms; furthest move ${motion.moved.px.toFixed(2)} px (${motion.moved.name})`
    )
    for (const { t, strip, words } of motion.frames) {
      const drawn = `strip ${strip.toFixed(2)}  ${Object.entries(words)
        .map(([text, value]) => `"${text}" ${value.toFixed(2)}`)
        .join('  ')}`
      if (drawn !== last) log.push(`  ${t.toFixed(0).padStart(5)} ms  ${drawn}`)
      last = drawn
    }
    writeFileSync(ctx.artifact('strip-frames.txt'), log.join('\n') + '\n')
    judge(label, report, motion, change)
  }

  await ready('Ball')
  await m.assertVisible({ text: NOTHING, timeout: 30000 })
  await check('to-live', 'Ball', {
    strip: 'up',
    from: 'No plays yet',
    to: 'Ball'
  })
  await check('words-only', 'Called Strike', {
    strip: 'still',
    from: 'Ball',
    to: 'Called strike'
  })
  await tap('Undo Called Strike')
  await check('to-disabled', 'Undo Ball', {
    strip: 'down',
    from: 'Ball',
    to: 'No plays yet'
  })
  await midFade(ctx, strip, log)
  await ctx.checkpoint('nothing-to-undo', { expect: [{ text: NOTHING }] })
  await strip.close()
  await travelled(
    ctx,
    await openStrip(ctx, world.ids.game, { width: 320, height: 568 }),
    log
  )
}

/** Ball, Undo and Ball again, each while the words before it still fade. */
async function midFade(
  ctx: HarnessContext,
  { m, web, ready, tap }: StripPage,
  log: string[]
): Promise<void> {
  const follow = wordsFollower(ctx, web, log)
  // A long frame can pass over the middle of a fade: try again then.
  for (let attempt = 1; ; attempt++) {
    await ready('Ball')
    const frames = await follow(`mid-fade ${attempt}`, [
      { label: 'Ball', after: 200 },
      { label: 'Undo', after: 0, midFade: true },
      { label: 'Ball', after: 0, midFade: true }
    ])
    wordsGoOn('mid-fade', frames)
    const clicks = frames.filter(one => one.clicked != null).length
    // Ball, Undo, Ball: an even number of clicks leaves no Ball to take back.
    const ballLeft = clicks % 2 === 1
    expect(ownOn(frames.at(-1)!, 0)?.text, `after ${clicks} clicks`).equals(
      ballLeft ? 'Ball' : 'No plays yet'
    )
    if (ballLeft) await tap('Undo Ball')
    await m.assertVisible({ text: NOTHING, timeout: 30000 })
    if (clicks === 3) return
    expect(attempt, 'attempts to change words during a fade').below(5)
  }
}

/** A line too long for the strip, changed and held once it has travelled. */
async function travelled(
  ctx: HarnessContext,
  { m, web, ready, tap }: StripPage,
  log: string[]
): Promise<void> {
  const follow = wordsFollower(ctx, web, log)
  await ready('Ball')
  // Four walks: the last one's line says where three runners went.
  for (let ball = 0; ball < 16; ball++) await tap('Ball')
  await m.assertVisible({
    css: `[data-testid="${SECONDARY}"]`,
    timeout: 30000
  })

  // Replaced once they are part of the way, and back within the fade.
  let long = ''
  for (let attempt = 1; ; attempt++) {
    const frames = await follow(`travelled, then replaced ${attempt}`, [
      { label: 'Ball', after: 500 },
      // The words start over: they come back once they are gone.
      { label: 'Undo', after: 1000 },
      { label: 'Ball', after: 3000 },
      { label: 'Undo', after: 0, midFade: true }
    ])
    wordsGoOn('travelled', frames)
    const started = clickOf(frames, 'Undo')
    const replaced = clickOf(frames, 'Ball', 1)
    const before = ownOn(frames[replaced], 1)!
    long = before.text
    const start = frames
      .slice(started)
      .flatMap(one => one.words)
      .find(one => one.text === long)!
    expect(start.x - before.x, 'the words had travelled').above(20)
    const leaving = frames
      .slice(replaced + 1)
      .flatMap(one => one.words)
      .filter(one => one.text === long && !one.own)
    expect(leaving.length, 'frames in which they leave').above(0)
    for (const one of leaving) expect(one.x).closeTo(before.x, STILL)
    if (frames.filter(one => one.clicked != null).length === 4) break
    expect(attempt, 'attempts to bring words back in a fade').below(5)
    await tap('Undo Ball')
  }

  // Held: the history opens over words that stay where they are.
  // They come back at their start, long before they next return to it.
  await tap('Ball')
  await sleep(1000)
  await tap('Undo Ball')
  await ready('Ball')
  const held = await follow('held', [], async () => {
    await sleep(1000)
    await m.longPressOn({ css: '[aria-label^="Undo "]' })
    await m.assertVisible({
      css: '[data-testid="scoring-tag-history"]',
      timeout: 10000
    })
  })
  wordsGoOn('held', held)
  const opened = held.findIndex(one => one.history)
  expect(opened, 'the history opened').above(0)
  const place = ownOn(held[opened - 1], 1)!
  expect(place.text).equals(long)
  expect(ownOn(held[0], 1)!.x - place.x, 'travelled when held').above(5)
  for (const frame of held.slice(opened))
    expect(ownOn(frame, 1)!.x, 'under the history').closeTo(place.x, STILL)
  // Let go: they carry on from there.
  const letGo = await follow('let go', [
    { label: 'Dismiss scoring history', after: 200 }
  ])
  wordsGoOn('let go', letGo)
  expect(letGo.at(-1)!.history).equals(false)
}

async function recorded(ctx: HarnessContext): Promise<void> {
  const field = await openScoringField(ctx, [])
  await field.shown(NOTHING)
  await recordScreen(field.m, ctx.runDir, 'undo-strip-motion', async () => {
    for (const [control, settled] of [
      ['Ball', 'Undo Ball'],
      ['Called Strike', 'Undo Called Strike'],
      ['Undo Called Strike', 'Undo Ball'],
      ['Undo Ball', NOTHING],
      ['Ball', 'Undo Ball']
    ]) {
      await field.tap(control)
      await field.shown(settled)
    }
  })
  await ctx.checkpoint('live-again', { expect: [{ text: '^Undo Ball$' }] })
  // Four walks: the last one's line is too long for the strip.
  for (let ball = 1; ball < 16; ball++) await field.tap('Ball')
  await recordScreen(field.m, ctx.runDir, 'undo-strip-travelled', async () => {
    await field.tap('Ball')
    await sleep(1000)
    // The words come back at their start, and have travelled when replaced.
    await field.tap('Undo Ball')
    await sleep(2500)
    await field.tap('Ball')
    await sleep(1000)
  })
  await ctx.checkpoint('travelled-replaced', {
    expect: [{ text: '^Undo Ball$' }]
  })
}

export default defineHarness({
  id: 'scoring/undo-history/strip-motion',
  title:
    'The Undo strip eases between live and disabled, and its words cross-fade in place',
  kind: 'e2e',
  covers: [
    'src/app/field/BaseballScreen.tsx',
    'src/app/scoring/UndoTicker.tsx'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D (gpu): a browser with one, and a
    // physical phone.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    },
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'live-and-disabled': async ctx => {
      if (ctx.surface === 'web-chromium') await sampled(ctx)
      else await recorded(ctx)
    }
  }
})
