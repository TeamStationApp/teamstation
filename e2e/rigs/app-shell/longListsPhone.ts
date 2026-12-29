import { expect } from 'chai'

import type { HarnessContext } from '../../core/spec'
import { appLink, openInApp } from '../app/pointAtStack'
import {
  type Bounds,
  centre,
  columnStep,
  columnValue,
  dragStep,
  flatten,
  percentOf,
  scaleOf,
  screenOf,
  sectionPill,
  type ViewNode
} from './longListsLogic'

/**
 * Drives the phone of the long lists scenarios (`app-shell/lists/long-lists-*`)
 * through maestro-d alone. What it reads of the screen is `longListsLogic.ts`'s.
 * Nothing here clears the app: the runner hands each scenario an app pointed
 * at the stack and signed out.
 */

export interface Phone {
  m: any
  platform: 'ios' | 'android'
  appId: string
  android: boolean
}

/** The `phone` role's device, attached to the develop app of the surface. */
export async function openPhone(ctx: HarnessContext): Promise<Phone> {
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { platform, appId })
  return { m, platform, appId, android: platform === 'android' }
}

/** Signs the world's person in through the app's own form, to Home. */
export async function signInPerson(
  ctx: HarnessContext,
  phone: Phone
): Promise<void> {
  await ctx.signIn('person', phone.m)
  await phone.m.assertVisible({ text: 'Your Home', timeout: 30000 })
}

export async function pause(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * How long the reads of a page may take. An iPhone's tree of a long page takes
 * tens of seconds, so these only end a wait that brings nothing.
 */
export const limits = {
  /**
   * One read's answer. Mason's iPhone driver gives a read up after 60 s and
   * may ask once more, so a read still open past both is never answered.
   */
  readMs: 150_000,
  /**
   * A page's reads until it stands still. The umpire schedule's sorts, the
   * slowest scenario that passes, make a dozen of these waits in 35 minutes.
   */
  settleMs: 600_000,
  /** A read that took this long is told in the run's log. */
  slowMs: 10_000
}

/**
 * Says in the run's log what the scenario does next. A run that is stopped
 * keeps nothing else of where it was.
 */
export function progress(step: string): void {
  console.error(`${new Date().toISOString().slice(11, 19)}Z ${step}`)
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Every node on the screen. A busy phone can miss a read's deadline, so a
 * read that fails is made again, up to eight times and until `until`. One
 * that is never answered is not: the next would wait behind it.
 */
export async function all(
  m: any,
  until = Date.now() + limits.settleMs
): Promise<ViewNode[]> {
  for (let read = 1; ; read++) {
    const started = Date.now()
    const given = Math.max(1, Math.min(limits.readMs, until - started))
    const signal = AbortSignal.timeout(given)
    try {
      const nodes = flatten((await m.hierarchy({ signal })) as ViewNode)
      const took = Date.now() - started
      if (took >= limits.slowMs)
        progress(`hierarchy() took ${seconds(took)}, ${nodes.length} nodes`)
      return nodes
    } catch (error) {
      const took = seconds(Date.now() - started)
      if (signal.aborted)
        throw new Error(
          given < limits.readMs
            ? `hierarchy() was cut off after ${took}: the time for reading the page was up`
            : `hierarchy() gave no answer in ${took}`
        )
      progress(`hierarchy() failed after ${took}: ${reasonOf(error)}`)
      if (read === 8) throw error
      if (Date.now() >= until)
        throw new Error(
          `hierarchy() failed ${read} times until the page's time was up, last: ${reasonOf(error)}`
        )
    }
  }
}

/** Reads until two agree half a second apart: a fling has stopped. */
export async function settled(m: any): Promise<ViewNode[]> {
  const started = Date.now()
  const until = started + limits.settleMs
  let last = JSON.stringify(await all(m, until))
  let reads = 1
  while (reads < 17 && Date.now() < until) {
    await pause(500)
    const now = await all(m, until)
    reads++
    if (JSON.stringify(now) === last) return now
    last = JSON.stringify(now)
  }
  expect.fail(
    `The screen never settled: ${reads} hierarchy() reads in ${seconds(Date.now() - started)}, no two in a row alike`
  )
}

export async function visible(
  m: any,
  text: string,
  timeout = 15000
): Promise<void> {
  await m.assertVisible({ text, timeout })
}

export async function shown(
  m: any,
  text: string,
  timeout = 3000
): Promise<boolean> {
  try {
    await m.assertVisible({ text, timeout })
    return true
  } catch {
    return false
  }
}

export async function tap(m: any, text: string): Promise<void> {
  await m.tapOn({ text, timeout: 15000 })
  await pause(700)
}

/**
 * A sheet's option, tapped once the sheet has stopped sliding up, and again
 * while it still shows: a tap during the slide lands where the option was.
 */
export async function choose(m: any, text: string): Promise<void> {
  await visible(m, text)
  for (let attempt = 0; attempt < 4; attempt++) {
    const option = (await settled(m)).find(
      node => node.text === text && node.bounds != null
    )
    if (option == null) return
    if (attempt === 3) break
    await tapAt(m, option.bounds!)
    await pause(700)
  }
  expect.fail(`${text} still shows after three taps`)
}

export async function tapAt(m: any, bounds: Bounds): Promise<void> {
  await m.tapOnPoint({ point: centre(bounds) })
}

/** A section pill of a team, division or game page, by its strip. */
export async function tapPill(m: any, name: string): Promise<void> {
  await tapAt(m, sectionPill(await all(m), name).bounds!)
  await pause(700)
}

/** Opens a page of the app by its own link, from a stopped app. */
export async function openPath(phone: Phone, path: string): Promise<void> {
  await openInApp(phone.m, phone.appId, appLink(path))
}

/** Up the page a screen's half at a time, as a reader's thumb goes. */
export async function scrollDown(m: any, times: number): Promise<void> {
  for (let swipe = 0; swipe < times; swipe++)
    await m.swipe({ start: '50%, 75%', end: '50%, 25%', duration: 300 })
}

/**
 * Where a finger starts on the page for `dy` legacy points: low on the page
 * to go up it, high to come down, as the legacy's WebDriverAgent gesture did.
 */
async function stroke(
  m: any,
  dy: number
): Promise<{ from: string; to: string; scale: number }> {
  const nodes = await all(m)
  const screen = screenOf(nodes)
  const scale = scaleOf(nodes)
  const x = screen.x + 200 * scale
  const start = screen.y + (dy > 0 ? 300 : 700) * scale
  return {
    from: percentOf(x, start, screen),
    to: percentOf(x, start + dy * scale, screen),
    scale
  }
}

/**
 * A drag of `dy` legacy points, slow enough that it leaves no fling worth
 * measuring.
 */
export async function drag(
  phone: Pick<Phone, 'm' | 'android'>,
  dy: number,
  ms: number
): Promise<void> {
  const { m } = phone
  const { from, to } = await stroke(m, dy)
  const step = dragStep(from, to, ms)
  await m[step.command](step.options)
}

/**
 * A fling of `dy` legacy points in `ms`: one stroke, let go while moving. An
 * Android driver has no path to drag along (Device Farm's answers dragPath
 * UNSUPPORTED), and its swipe already lets go while moving: `input swipe`
 * locally, a W3C stroke with no pause before the lift on a cloud phone.
 */
export async function fling(
  phone: Pick<Phone, 'm' | 'android'>,
  dy: number,
  ms: number
): Promise<void> {
  const { m } = phone
  const { from, to } = await stroke(m, dy)
  if (phone.android) await m.swipe({ start: from, end: to, duration: ms })
  else await m.dragPath({ points: [from, to], duration: ms })
}

/**
 * An Android wheel turned to `target` by its rows: it draws three, so a row
 * further off is reached by tapping the drawn row nearest it until it shows.
 * Each tap waits for the column to stop, as a tap while it moves lands on the
 * row that slid under it, and the wheel is turned once it stands on `target`.
 */
export async function turnColumn(
  m: any,
  prefix: string,
  options: readonly string[],
  target: string
): Promise<void> {
  for (let step = 0; step <= options.length + 2; step++) {
    let nodes: ViewNode[] = []
    let row: ViewNode | undefined
    for (let read = 0; read < 10 && row == null; read++) {
      nodes = await settled(m)
      row = columnStep(nodes, prefix, options, target)
      if (row == null) await pause(500)
    }
    if (row == null) expect.fail(`No row of ${prefix} on the screen`)
    if (columnValue(nodes, prefix, options) === target) return
    await tapAt(m, row.bounds!)
    await pause(600)
  }
  expect.fail(`${prefix} never stood on ${target}`)
}
