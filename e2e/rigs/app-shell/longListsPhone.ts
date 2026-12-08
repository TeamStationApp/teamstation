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

/** Every node on the screen. A busy phone can miss a read's deadline. */
export async function all(m: any): Promise<ViewNode[]> {
  for (let read = 0; ; read++) {
    try {
      return flatten((await m.hierarchy()) as ViewNode)
    } catch (error) {
      if (read === 7) throw error
    }
  }
}

/** Reads until two agree half a second apart: a fling has stopped. */
export async function settled(m: any): Promise<ViewNode[]> {
  let last = JSON.stringify(await all(m))
  for (let read = 0; read < 16; read++) {
    await pause(500)
    const now = await all(m)
    if (JSON.stringify(now) === last) return now
    last = JSON.stringify(now)
  }
  expect.fail('The screen never settled')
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
  const step = dragStep(phone.android, from, to, ms)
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
