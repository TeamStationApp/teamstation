/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Page functions are serialized without compiler helpers. */
import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import { MEDIA_FEATURES_GAP, pageFor } from '../../core/masonGap'
import { isWaitTimeout } from '../../core/masonPage'
import { BlockedError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import { exists, waitForCss, type Web } from '../../core/webReads'
import { heldCheckFailed, type Sample } from './stackMotionLogic'

/**
 * Drives the navigation specs' browser window (`app-shell/navigation/*` on
 * `web-chromium`): a phone-sized touch window signed in as the
 * `stack-transitions` world's reader, the page's own clock held half way
 * through a move, and what the page shows read back. Every tap is
 * Mason's; the page is only read, through the session's `web`, and the clock
 * gate only watches.
 */

/** The legacy window: an iPhone's 402 by 874 points, with touch. */
export const PHONE = { width: 402, height: 874 }

/**
 * How long a settled page is left alone, in ms, before its scenes are read:
 * the app's own requests are not seen here, only given a moment to start.
 */
const QUIET_MS = 150

/** The stack's web origin, without a trailing slash. */
export const originOf = (ctx: HarnessContext): string =>
  ctx.stack.origin.replace(/\/+$/, '')

/** Clears the stack's sign-in limits, so a scenario may sign in again. */
export async function clearSignInLimits(ctx: HarnessContext): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no rateLimits control')
  await control.rateLimits({
    clear: ['password', 'passwordParameters', 'emailCode']
  })
}

/**
 * Runs in the page before any of its scripts. Every animation in the app
 * runs on `requestAnimationFrame`, so this gate can stop the clock: while
 * `__hold` is set the callbacks queue instead of running and the page stands
 * still mid-move. A sampler records each scene and page wrapper's transform
 * on every frame, and sets `__hold` the first time an incoming wrapper is
 * half way in, or an outgoing one half way out.
 */
function installGate(): void {
  const w = window as unknown as {
    __hold: boolean
    __held: boolean
    __sample: string | null
    __samples: Sample[]
    __queue: FrameRequestCallback[]
    __release: () => void
  }
  w.__hold = false
  w.__held = false
  w.__sample = null
  w.__samples = []
  w.__queue = []
  const native = window.requestAnimationFrame.bind(window)
  const offsetOf = (element: Element): { x: number; y: number } => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform)
    return { x: matrix.m41, y: matrix.m42 }
  }
  let sampled = -1
  const sample = (time: number): void => {
    const selector = w.__sample
    // Once a frame: every callback in it sees the same page.
    if (selector == null || time === sampled) return
    sampled = time
    for (const element of document.querySelectorAll(selector)) {
      const html = element as HTMLElement
      const { x, y } = offsetOf(element)
      const { scene, sceneRole, page, pageRole } = html.dataset
      const role =
        sceneRole !== undefined
          ? sceneRole
          : pageRole !== undefined
            ? pageRole
            : ''
      w.__samples.push({
        t: Math.round(time),
        key: scene !== undefined ? scene : page !== undefined ? page : '',
        role,
        x: Math.round(x),
        y: Math.round(y)
      })
      if (w.__held) continue
      const width = innerWidth
      const height = innerHeight
      const halfway =
        role === 'incoming'
          ? (x !== 0 && Math.abs(x) <= width / 2) ||
            (y !== 0 && Math.abs(y) <= height / 2)
          : role === 'outgoing' &&
            (Math.abs(x) >= width / 2 || Math.abs(y) >= height / 2)
      if (halfway) {
        w.__held = true
        w.__hold = true
      }
    }
  }
  window.requestAnimationFrame = (callback: FrameRequestCallback): number =>
    native(time => {
      if (w.__hold) {
        w.__queue.push(callback)
        return
      }
      // A sampler that threw must not stop the app's own frame.
      try {
        sample(time)
      } catch (error) {
        ;(window as unknown as { __error: string }).__error = String(error)
      }
      callback(time)
    })
  w.__release = () => {
    w.__hold = false
    const queued = w.__queue.splice(0)
    for (const callback of queued) native(callback)
  }
}

/**
 * A phone-sized touch window signed in as `role` through the real password
 * form, on Home. With `gate`, the page's animation clock can be held
 * (`measure`), and motion is wanted whatever the browser prefers. A spec that
 * needs no touch passes `touch: false`, and gates its page with `gateNow`.
 */
export async function navigationWindow(
  ctx: HarnessContext,
  role: string,
  options: { gate?: boolean; touch?: boolean } = {}
): Promise<WebSession> {
  const session = await ctx.browser(PHONE, {
    ...(options.touch === false ? {} : { touch: PHONE }),
    ...(options.gate === true
      ? { beforeLoad: `(${installGate.toString()})()` }
      : {})
  })
  try {
    if (options.gate === true)
      await pageFor(session, MEDIA_FEATURES_GAP).emulateMediaFeatures([
        { name: 'prefers-reduced-motion', value: 'no-preference' }
      ])
    await session.m.openLink({ link: `${originOf(ctx)}/` })
    await clearSignInLimits(ctx)
    await ctx.signIn(role, session.m)
    return session
  } catch (error) {
    await session.close()
    throw error
  }
}

/**
 * Lets the open page's animation clock be held (`measure`) until its next
 * load, in a browser that runs no script before a page's own. Such a browser
 * cannot be told to want motion either, so it must already.
 */
export async function gateNow(web: Web): Promise<void> {
  const reduced = await web.web.evaluate(
    () => matchMedia('(prefers-reduced-motion: reduce)').matches
  )
  if (reduced)
    throw new BlockedError(
      'mason-gap:reduced-motion: this browser asks for reduced motion'
    )
  await web.web.evaluate(installGate)
}

/** A line of the scenario's log, in the run directory. */
export function note(ctx: HarnessContext, file: string, line: string): void {
  appendFileSync(ctx.artifact(file), line + '\n')
}

/**
 * Waits for `text` on the page as shown: `innerText`, so a hidden tab pane or
 * a scene behind the top one does not count. Polled on an interval: the
 * gate may hold animation frames.
 */
export async function contains(web: Web, text: string): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => document.body.innerText.includes(wanted),
    { pollMs: 50, timeout: 30000 },
    text
  )
}

/**
 * Whether `wait` came true: false once it runs out on a page that answers.
 * One whose last read threw is the test breaking, and is thrown.
 */
async function cameTrue(wait: Promise<unknown>): Promise<boolean> {
  try {
    await wait
    return true
  } catch (error) {
    if (isWaitTimeout(error) && error.lastError === undefined) return false
    throw error
  }
}

/** Gives the page `QUIET_MS` to start what the last step set off. */
export async function quiet(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, QUIET_MS))
}

/**
 * `text` on the page, a moment's quiet, and no scene or page still sliding
 * in or out: a selector can find a leaving copy of a row just before it
 * goes, and a measurement started mid-move would hold that move instead.
 */
export async function settle(web: Web, text: string): Promise<void> {
  await contains(web, text)
  await quiet()
  await web.web.waitFor(
    () =>
      document.querySelector(
        '[data-scene-role="incoming"], [data-scene-role="outgoing"], [data-page-role="outgoing"]'
      ) === null,
    { pollMs: 50, timeout: 10000 }
  )
}

/** The page's path and query. */
export async function pathOf(web: Web): Promise<string> {
  return await web.web.evaluate(() => location.pathname + location.search)
}

/** The page's whole text, hidden copies included. */
export async function bodyText(web: Web): Promise<string> {
  return (await web.web.evaluate(() => document.body.textContent)) ?? ''
}

/** Whether an element labelled `label` is in the page. */
export async function labeled(web: Web, label: string): Promise<boolean> {
  return await exists(web, `[aria-label="${label}"]`)
}

/** Taps the element `css` names, once it is in the page. */
export async function tapCss(web: Web, css: string): Promise<void> {
  await waitForCss(web, css, { timeout: 15000 })
  await web.m.tapOn({ css, timeout: 15000 })
}

/**
 * Taps the top screen's `css`. A covered screen keeps its rows in the DOM
 * where no tap reaches them: the top screen's match a tap at its centre
 * lands on is marked, and that is tapped.
 */
export async function tapTopCss(web: Web, css: string): Promise<void> {
  await waitForCss(web, css, { timeout: 15000 })
  const marked = await web.web.evaluate((selector: string) => {
    const top = document.querySelector('[data-scene-role="top"]')
    for (const node of (top === null ? document : top).querySelectorAll(
      selector
    )) {
      node.scrollIntoView({ block: 'center' })
      const rect = node.getBoundingClientRect()
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2
      )
      if (hit !== null && node.contains(hit)) {
        node.setAttribute('data-e2e-tap', 'here')
        return true
      }
    }
    return false
  }, css)
  await web.m.tapOn({
    css: marked ? '[data-e2e-tap="here"]' : css,
    timeout: 15000
  })
  if (marked)
    await web.web.evaluate(() => {
      for (const node of document.querySelectorAll('[data-e2e-tap]'))
        node.removeAttribute('data-e2e-tap')
    })
}

/** Taps the control whose accessible name is `text`. */
export async function tapText(
  web: Web,
  text: string,
  role = 'button'
): Promise<void> {
  await web.m.tapOn({ text, role, timeout: 15000 })
}

/** Types `value` into the field labelled `label`, on the top screen where it is there. */
export async function fill(
  web: Web,
  label: string,
  value: string
): Promise<void> {
  const bare = `[aria-label="${label}"]:is(input, textarea)`
  const top = `[data-scene-role="top"] ${bare}`
  const onTop = await cameTrue(waitForCss(web, top, { timeout: 10000 }))
  const css = onTop ? top : bare
  await web.m.tapOn({ css, timeout: 10000 })
  await web.m.inputText({ text: value, css })
  await web.web.waitFor(
    (selector: string, wanted: string) => {
      const input = document.querySelector<HTMLInputElement>(selector)
      return input !== null && input.value === wanted
    },
    { pollMs: 50, timeout: 10000 },
    css,
    value
  )
}

/** Browser Back and Forward, as Mason's script in the page. */
// Deferred, so the script answers before the history move: a move that
// leaves the document would otherwise close the page the script runs in.
export const BACK = {
  script: 'setTimeout(() => history.back(), 0); return true'
}
export const FORWARD = {
  script: 'setTimeout(() => history.forward(), 0); return true'
}

/** What `measure` is told beyond the move itself. */
export interface MeasureOptions {
  /** Where the held frame is saved, in the run directory. */
  screenshot?: string
  /** A check run while the frame is held, answering what it saw in words. */
  check?: (web: Web) => Promise<string>
  /** The log the samples go to, in the run directory. */
  log: string
}

/**
 * Starts sampling `selector`'s wrappers, runs `action`, and holds the frame
 * where the incoming wrapper is half way in: screenshots it and runs the
 * held check, then lets the page go on. The whole move's samples go to the
 * log and are returned for the scenario's own checks. Fails when the move
 * never reached half way, or when the held check saw something wrong.
 */
export async function measure(
  ctx: HarnessContext,
  web: Web,
  label: string,
  selector: string,
  action: () => Promise<void>,
  options: MeasureOptions
): Promise<Sample[]> {
  await web.web.evaluate((sampled: string) => {
    const w = window as unknown as {
      __held: boolean
      __sample: string | null
      __samples: Sample[]
    }
    w.__held = false
    w.__samples = []
    w.__sample = sampled
  }, selector)
  await action()
  const held = await cameTrue(
    web.web.waitFor(() => (window as unknown as { __hold: boolean }).__hold, {
      timeout: 5000,
      pollMs: 25
    })
  )
  if (held && options.screenshot != null)
    await web.m.takeScreenshot({ path: ctx.artifact(options.screenshot) })
  const extra =
    held && options.check != null ? await options.check(web) : undefined
  await web.web.evaluate(() => {
    ;(window as unknown as { __release: () => void }).__release()
  })
  await new Promise(resolve => setTimeout(resolve, 700))
  const samples = await web.web.evaluate(() => {
    const w = window as unknown as {
      __sample: string | null
      __samples: Sample[]
    }
    w.__sample = null
    return w.__samples
  })
  note(
    ctx,
    options.log,
    `${label}: held=${held}${extra == null ? '' : ' ' + extra}`
  )
  for (const s of samples)
    note(ctx, options.log, `  t=${s.t} ${s.role} ${s.key} x=${s.x} y=${s.y}`)
  if (!held) expect.fail(`${label}: never reached half way`)
  if (heldCheckFailed(extra)) expect.fail(`${label}: ${extra}`)
  return samples
}
