import type { WebSession } from '../../core/spec'
import { appFetchThroughWindow } from '../appFetch'

/**
 * A list whose read again is held in the page: what a person does with the
 * list as it is, a press or the focus of a row, falls before the answer, and
 * the answer comes while it lasts.
 */

type Web = Pick<WebSession, 'web'>

interface HeldPage {
  __held: Array<() => void>
  __holds: string | null
  __opened: number
  __focus: { frames: number; lost: number } | null
}

/**
 * Holds the page's reads whose address contains `path` until `letGo`. Asked
 * again after each load of the page.
 */
export async function holdReads(web: Web, path: string): Promise<void> {
  await appFetchThroughWindow(web.web)
  // No ?? or ?. in the page: sucrase turns them into helpers it lacks.
  await web.web.evaluate((held: string) => {
    const page = window as unknown as HeldPage
    page.__holds = held
    if (page.__held !== undefined) return
    page.__held = []
    page.__opened = 0
    const own = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (page.__holds !== null && url.includes(page.__holds))
        await new Promise<void>(resolve => page.__held.push(resolve))
      return await own(input, init)
    }
    const push = window.history.pushState.bind(window.history)
    window.history.pushState = (...entry) => {
      page.__opened += 1
      push(...entry)
    }
  }, path)
}

/** Waits until a read is held. */
export async function untilHeld(web: Web): Promise<void> {
  await web.web.waitFor(
    () => (window as unknown as HeldPage).__held.length > 0,
    { timeout: 10_000, pollMs: 50 }
  )
}

/** Lets the held reads go, and holds none after. */
export async function letGo(web: Web): Promise<void> {
  await web.web.evaluate(() => {
    const page = window as unknown as HeldPage
    page.__holds = null
    page.__held.splice(0).forEach(go => {
      go()
    })
  })
}

/** Lets the held reads go `ms` after the next pointer goes down. */
export async function letGoOncePressed(web: Web, ms: number): Promise<void> {
  await web.web.evaluate((after: number) => {
    const page = window as unknown as HeldPage
    const go = (): void => {
      page.__holds = null
      page.__held.splice(0).forEach(each => {
        each()
      })
    }
    page.__opened = 0
    document.addEventListener('pointerdown', () => setTimeout(go, after), {
      once: true,
      capture: true
    })
  }, ms)
}

/** How many screens have been opened since `letGoOncePressed`. */
export async function opened(web: Web): Promise<number> {
  return await web.web.evaluate(() => (window as unknown as HeldPage).__opened)
}

/**
 * Focuses what stands just before the button labelled `label` in the order
 * Tab goes, so that one press of Tab reaches it.
 */
export async function focusBefore(web: Web, label: string): Promise<void> {
  await web.web.evaluate((name: string) => {
    const stops = [
      ...document.querySelectorAll<HTMLElement>(
        'a[href], button, input, [tabindex="0"]'
      )
    ].filter(node => node.offsetParent !== null)
    const at = stops.findIndex(node => node.getAttribute('aria-label') === name)
    if (at < 1) throw new Error(`nothing to focus before "${name}"`)
    stops[at - 1].focus()
  }, label)
}

/** Records, in every frame from now, whether the focus stays where it is. */
export async function watchFocus(
  web: Web
): Promise<() => Promise<{ frames: number; lost: number }>> {
  await web.web.evaluate(() => {
    const page = window as unknown as HeldPage
    const seen = { frames: 0, lost: 0 }
    page.__focus = seen
    const focused = document.activeElement
    const look = (): void => {
      if (page.__focus !== seen) return
      seen.frames += 1
      if (document.activeElement !== focused) seen.lost += 1
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  return async () =>
    await web.web.evaluate(() => {
      const page = window as unknown as HeldPage
      const seen = page.__focus
      page.__focus = null
      if (seen === null) return { frames: 0, lost: 0 }
      return seen
    })
}

/** The label of what has the focus. */
export async function focusedLabel(web: Web): Promise<string | null> {
  return await web.web.evaluate(() =>
    document.activeElement === null
      ? null
      : document.activeElement.getAttribute('aria-label')
  )
}
