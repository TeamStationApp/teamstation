import type { WebSession } from '../../core/spec'

type EvalPage = Pick<WebSession['page'], 'evaluate'>

/**
 * Where a view's top stands in each frame. What the page runs uses neither ?.
 * nor ??: sucrase turns both into helpers the page lacks.
 */
export async function watchTop(
  page: EvalPage,
  css: string
): Promise<() => Promise<number[]>> {
  await page.evaluate(`(() => {
    const frames = (window.__tops = [])
    const look = () => {
      if (window.__tops !== frames) return
      const view = document.querySelector(${JSON.stringify(css)})
      if (view) frames.push(view.getBoundingClientRect().top)
      requestAnimationFrame(look)
    }
    look()
  })()`)
  return async () =>
    (await page.evaluate(`(() => {
      const frames = window.__tops
      window.__tops = null
      return frames
    })()`)) as number[]
}

/** A browser scrolls by whole pixels, over contents that ease by less. */
const ROUNDING_PX = 1

/**
 * What of its way a view went back on, or undefined: from where it stood to
 * where it ends it goes up, or down, or stays.
 */
export function oneWayProblem(tops: readonly number[]): string | undefined {
  if (tops.length === 0) return 'it was never drawn'
  const from = tops[0]
  const to = tops[tops.length - 1]
  const way = `${from.toFixed(1)} to ${to.toFixed(1)} px`
  let up = from
  let down = from
  let rose = 0
  let fell = 0
  for (const top of tops) {
    up = Math.min(up, top)
    down = Math.max(down, top)
    fell = Math.max(fell, top - up)
    rose = Math.max(rose, down - top)
  }
  if (Math.min(rose, fell) <= ROUNDING_PX) return undefined
  return `on its way from ${way} it went ${rose.toFixed(1)} px up and ${fell.toFixed(1)} px down`
}

/** Midway through a change of the header, which takes 220 ms. */
const MIDWAY_MS = 90

/**
 * Presses one tab, and the other midway through the change. In the page, whose
 * own clock is slowed: a press from outside takes as long as it takes. What
 * `watchTop` read until then is dropped. Tells where the view stood as it was
 * turned back.
 */
export async function turnBack(
  page: EvalPage,
  first: string,
  then: string,
  css: string
): Promise<number> {
  return (await page.evaluate(`new Promise(done => {
    const press = name =>
      document.querySelector('[role="tab"][aria-label="' + name + '"]').click()
    press(${JSON.stringify(first)})
    let began
    const look = () => {
      if (began === undefined) began = performance.now()
      if (performance.now() - began < ${MIDWAY_MS}) {
        requestAnimationFrame(look)
        return
      }
      const top = document.querySelector(${JSON.stringify(css)}).getBoundingClientRect().top
      if (window.__tops) window.__tops.splice(0, Infinity, top)
      press(${JSON.stringify(then)})
      done(top)
    }
    requestAnimationFrame(look)
  })`)) as number
}
