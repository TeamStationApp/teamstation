import type { WebSession } from '../../core/spec'

type EvalPage = Pick<WebSession['page'], 'evaluate'>

/**
 * How much of a view's height is drawn in each frame, what the boxes around it
 * cut left out: the motion check judges a view by its place and size, and one
 * cut and then whole keeps both.
 *
 * What the page runs uses neither ?. nor ??: sucrase turns both into helpers
 * the page lacks.
 */
export async function watchDrawnPart(
  page: EvalPage,
  css: string
): Promise<() => Promise<number[]>> {
  await page.evaluate(`(() => {
    const frames = (window.__drawnPart = [])
    const look = () => {
      if (window.__drawnPart !== frames) return
      const view = document.querySelector(${JSON.stringify(css)})
      if (view) {
        const own = view.getBoundingClientRect()
        let top = Math.max(0, own.top)
        let bottom = Math.min(innerHeight, own.bottom)
        for (let at = view.parentElement; at && at !== document.body; at = at.parentElement) {
          if (getComputedStyle(at).overflowY === 'visible') continue
          const box = at.getBoundingClientRect()
          top = Math.max(top, box.top)
          bottom = Math.min(bottom, box.bottom)
        }
        frames.push(Math.max(0, bottom - top))
      }
      requestAnimationFrame(look)
    }
    look()
  })()`)
  return async () =>
    (await page.evaluate(`(() => {
      const frames = window.__drawnPart
      window.__drawnPart = null
      return frames
    })()`)) as number[]
}

/** A step of the drawn part that no ease makes between two frames. */
const STEP_PX = 4

/**
 * What flashed, or undefined: a part that came, or went, in one frame and was
 * put back later in one frame too.
 */
export function flashProblem(frames: readonly number[]): string | undefined {
  for (let at = 1; at < frames.length; at++) {
    const from = frames[at - 1]
    const step = frames[at] - from
    if (Math.abs(step) <= STEP_PX) continue
    const back = frames.findIndex(
      (height, k) =>
        k > at &&
        (frames[k - 1] - height) * Math.sign(step) > STEP_PX &&
        Math.abs(height - from) <= STEP_PX / 2
    )
    if (back >= 0)
      return `${from.toFixed(1)} px of it were drawn, then ${frames[at].toFixed(1)} px for ${back - at} frames, then ${frames[back].toFixed(1)} px again`
  }
  return undefined
}

/**
 * Slows the page's timers as `slowMotion` does its clock, so that what a timer
 * ends after a move still ends after it. For a page whose next step waits for
 * none of them: every timer is as much later.
 */
export async function slowTimers(
  page: EvalPage,
  slower: number
): Promise<void> {
  await page.evaluate(`(() => {
    if (window.__slowTimers) return
    window.__slowTimers = true
    const own = window.setTimeout.bind(window)
    window.setTimeout = (run, ms, ...rest) => own(run, (ms || 0) * ${slower}, ...rest)
  })()`)
}
