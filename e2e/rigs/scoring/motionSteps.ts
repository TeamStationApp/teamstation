import { strict as assert } from 'node:assert'
import { parse } from 'node:path'

import {
  checkMotion,
  MotionError,
  type MotionPage,
  type MotionReport
} from '../../core/motion'
import type { HarnessContext } from '../../core/spec'
import { recordScreen } from '../../core/video'

/**
 * A change on the page judged frame by frame, and filmed. The two are done
 * in turn where a scenario can make the change twice: a page that is being
 * recorded draws fewer frames to judge.
 */

/** How many times slower the page's motion plays while it is measured. */
export const SLOWER = 3

type EvalPage = Pick<MotionPage, 'evaluate'>

/**
 * Slows the page's animations alike: the clock Reanimated reads, and the
 * browser's own slide of a modal, which takes 250 ms. Every move keeps its
 * path and has more frames to be judged by, on a machine that draws a page
 * only some fifteen times a second. (DevTools' playback rate would not do:
 * it slows the time a frame is given, not `performance.now`, and Reanimated
 * then stands still.) A page slow to draw its first frame, such as a long
 * list, takes a higher `slower`: a short fade would be over by then.
 */
export async function slowMotion(
  page: EvalPage,
  slower = SLOWER
): Promise<void> {
  await setRate(page, slower)
}

/** Gives a slowed page its own pace again, its clock going on from where it is. */
export async function normalMotion(page: EvalPage): Promise<void> {
  await setRate(page, 1)
}

async function setRate(page: EvalPage, slower: number): Promise<void> {
  await page.evaluate(`(() => {
    let clock = window.__motionClock
    if (clock == null) {
      const now = performance.now.bind(performance)
      const frame = window.requestAnimationFrame.bind(window)
      const start = now()
      clock = { now, from: start, at: start, slower: 1 }
      clock.read = t => clock.at + (t - clock.from) / clock.slower
      window.__motionClock = clock
      performance.now = () => clock.read(now())
      window.requestAnimationFrame = run => frame(t => run(clock.read(t)))
    }
    const real = clock.now()
    clock.at = clock.read(real)
    clock.from = real
    clock.slower = ${slower}
    let style = document.getElementById('motion-clock')
    if (style == null) {
      style = document.createElement('style')
      style.id = 'motion-clock'
      document.head.append(style)
    }
    style.textContent = ${slower} === 1 ? '' : '* { animation-duration: ${250 * slower}ms !important }'
  })()`)
}

/** What moves on its own over the field, or is only a modal's unnamed box. */
const FIELD: Array<string | RegExp> = [
  // The runner under the scorer's finger, the players' nameplates and the
  // targets he is dropped on.
  /^(Player|#)\s?\d/,
  /^(Safe|Out)( drag target)?$/,
  // The unseen box a lineup's card is dropped on, which stands in the card's
  // new place at once: the card in it is what is drawn, and eases there.
  /^Reorder /,
  // React Native for Web names a modal's own box only once it is up; the
  // sheet in it is what is drawn.
  '[dialog]'
]

/**
 * Boxes that draw nothing, so stand or go in one frame unseen: a modal's own,
 * and the menu's and the held Undo's list's tap area, window and frame. What
 * is drawn in them, the list and its dim, has names of its own and is judged.
 */
export const UNSEEN_BOXES = [
  '[dialog]',
  'Dismiss More',
  'Dismiss scoring history',
  'scoring-history-viewport',
  'scoring-history-frame'
]

export interface SampleOptions {
  /** Also not judged, besides the field's own. */
  ignore?: Array<string | RegExp>
  /** Judges only the elements this names, where more than the step's own moves. */
  only?: RegExp
}

/**
 * Makes one change on a slowed page and fails when a frame of it jumps.
 */
export async function sampleStep(
  ctx: Pick<HarnessContext, 'artifact'>,
  page: MotionPage,
  label: string,
  act: () => Promise<unknown>,
  { ignore = [], only }: SampleOptions = {}
): Promise<MotionReport> {
  const check = await checkMotion(page, label, act, {
    dir: ctx.artifact('motion'),
    strip: false,
    maxMs: 6000 * SLOWER,
    ignore: [...FIELD, ...ignore]
  })
  assert(check.changed, `${label} was sampled`)
  const flags = check.flags.filter(
    flag => only == null || flag.elements.some(name => only.test(name))
  )
  if (flags.length > 0) throw new MotionError({ ...check, flags })
  return check
}

/** A view's colours and opacity as a frame drew them. */
type Look = Record<'fill' | 'border' | 'ink' | 'opacity', string>

/**
 * Makes one change on a slowed page and fails when a colour or the opacity of
 * the view `css` names goes from its old value to its new one in one frame,
 * which `sampleStep` does not judge. `parts` leaves out the ink of a view whose
 * words or glyph are swapped: those cross-fade as layers of one colour each.
 */
export async function colorsCross(
  page: EvalPage,
  css: string,
  act: () => Promise<unknown>,
  parts: ReadonlyArray<keyof Look> = ['fill', 'border', 'ink', 'opacity']
): Promise<void> {
  await page.evaluate(`(() => {
    const looks = (window.__looks = [])
    const look = () => {
      const node = document.querySelector(${JSON.stringify(css)})
      if (node != null) {
        const own = getComputedStyle(node)
        const word = node.querySelector('[dir="auto"]') || node
        looks.push({
          fill: own.backgroundColor,
          border: own.borderTopColor,
          ink: getComputedStyle(word).color,
          opacity: own.opacity
        })
      }
      if (window.__looks === looks) requestAnimationFrame(look)
    }
    look()
  })()`)
  await act()
  await rest(400 * SLOWER)
  const looks = (await page.evaluate(`(() => {
    const looks = window.__looks
    window.__looks = null
    return looks
  })()`)) as Look[]
  const changed = parts.filter(part => looks[0][part] !== looks.at(-1)![part])
  assert(changed.length > 0, `${css} changed how it looks`)
  for (const part of changed)
    assert(
      new Set(looks.map(look => look[part])).size > 2,
      `the ${part} of ${css} changed in one frame`
    )
}

/** Long enough on film to see each step at rest. */
export async function rest(ms = 900): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Films `act` as the artifact `name`, a rest before it and after it. */
export async function filmed(
  ctx: Pick<HarnessContext, 'artifact'>,
  m: any,
  name: string,
  act: () => Promise<void>
): Promise<void> {
  const { dir, name: film } = parse(ctx.artifact(name))
  await recordScreen(m, dir, film, async () => {
    await rest()
    await act()
    await rest()
  })
}

/**
 * Starts filming the artifact `name`, for a walk that films only its later
 * part: answers what ends the film and keeps it.
 */
export async function startFilm(
  ctx: Pick<HarnessContext, 'artifact'>,
  m: any,
  name: string
): Promise<() => Promise<void>> {
  const { dir, name: film } = parse(ctx.artifact(name))
  let over!: () => void
  const end = new Promise<void>(resolve => {
    over = resolve
  })
  let kept!: Promise<unknown>
  await new Promise<void>((resolve, reject) => {
    kept = recordScreen(m, dir, film, async () => {
      resolve()
      await end
    })
    kept.catch(reject)
  })
  return async () => {
    over()
    await kept
  }
}
