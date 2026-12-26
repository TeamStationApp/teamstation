import type { WebSession } from '../../core/spec'

/** The selector's thumb against the chosen tab, as one frame drew them. */
export interface ThumbFrame {
  /** Which tab is chosen, by its name. */
  tab: string
  /** How far the thumb's left edge is from the tab's. */
  off: number
  /** How much the thumb's width, height or top differs from the tab's. */
  misfit: number
}

/**
 * Begins to read the roster selector's thumb on every frame of the page, and
 * answers what ends it and gives the frames. The motion check leaves the thumb
 * out: only against its tab can its place be judged, as both move.
 *
 * What the page runs uses neither ?. nor ??: sucrase turns both into helpers
 * the page lacks.
 */
export async function watchThumb(
  page: WebSession['page']
): Promise<() => Promise<ThumbFrame[]>> {
  await page.evaluate(`(() => {
    const frames = (window.__thumb = [])
    const look = () => {
      if (window.__thumb !== frames) return
      const pill = document.querySelector('[data-testid="Roster selector fit"]')
      const thumb = pill && pill.querySelector('[data-testid="Roster selector thumb"]')
      const tab = pill && pill.querySelector('[role="tab"][aria-selected="true"]')
      if (thumb && tab) {
        const a = thumb.getBoundingClientRect()
        const b = tab.getBoundingClientRect()
        frames.push({
          tab: String(tab.getAttribute('aria-label')),
          off: a.x - b.x,
          misfit: Math.max(
            Math.abs(a.width - b.width),
            Math.abs(a.height - b.height),
            Math.abs(a.y - b.y)
          )
        })
      }
      requestAnimationFrame(look)
    }
    look()
  })()`)
  return async () =>
    (await page.evaluate(`(() => {
      const frames = window.__thumb
      window.__thumb = null
      return frames
    })()`)) as ThumbFrame[]
}

/**
 * What is wrong with how the thumb went to the tab `to`, or undefined: it is as
 * large as its tab in every frame, and slides to a new choice, no frame taking
 * it more than a quarter of the way, to stand on it at the end. Not `slides`,
 * with Reduce Motion, it may be there at once.
 */
export function thumbProblem(
  frames: ThumbFrame[],
  to: string,
  slides: boolean
): string | undefined {
  const misfit = Math.max(...frames.map(frame => frame.misfit))
  if (misfit > 1)
    return `the thumb is ${misfit.toFixed(1)} px off its tab's size`
  const way = frames.filter(frame => frame.tab === to).map(frame => frame.off)
  if (way.length === 0) return `${to} was never chosen`
  const last = way[way.length - 1]
  if (Math.abs(last) > 1)
    return `the thumb ends ${last.toFixed(1)} px from ${to}`
  if (!slides) return undefined
  const whole = Math.abs(way[0])
  if (whole < 1) return `the thumb was at ${to} as it was chosen`
  for (let at = 1; at < way.length; at++) {
    const step = Math.abs(way[at] - way[at - 1])
    if (step > whole / 4)
      return `the thumb went ${step.toFixed(1)} of its ${whole.toFixed(1)} px to ${to} in one frame`
  }
  return undefined
}
