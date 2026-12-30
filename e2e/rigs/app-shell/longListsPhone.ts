import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import { HarnessError } from '../../core/result'
import { currentRun } from '../../core/runScope'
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
  reachesScreen,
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
   * One read's answer. The runner sends a read again for five minutes while
   * the hub is away (`HUB_OUTAGE_MS`), and Mason's iPhone driver gives one up
   * after 60 s and may ask once more. A read still open past all of that is
   * never answered.
   */
  readMs: 450_000,
  /**
   * A call still open this long when the page's time ends was not cut off, it
   * was never answered: both of the iPhone driver's tries are past, and the
   * slowest read that answers takes about 45 s.
   */
  stuckMs: 120_000,
  /**
   * A page's reads until it stands still. The umpire schedule's sorts, the
   * slowest scenario that passes, make a dozen of these waits in 35 minutes.
   */
  settleMs: 600_000,
  /**
   * How long Mason may look for one part of a page. An iPhone answers for one
   * of a long page in 15 to 19 s, past the 12 s Mason gives it by default.
   */
  partMs: 60_000,
  /** A read that took this long is told in the run's log. */
  slowMs: 10_000
}

/**
 * Says what the scenario does next, on the console and in the run's own
 * `progress.txt`, beside its tools' output. A run that is stopped keeps
 * nothing else of where it was.
 */
export function progress(step: string): void {
  const line = `${new Date().toISOString().slice(11, 19)}Z ${step}`
  console.error(line)
  const dir = currentRun()?.toolOutputDir
  if (dir == null) return
  mkdirSync(dir, { recursive: true })
  appendFileSync(join(dir, 'progress.txt'), `${line}\n`)
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** Reads made: of a whole page, and of one part of it. */
interface ReadCounts {
  whole: number
  parts: number
}

const countsOf = new WeakMap<object, ReadCounts>()

function counted(m: object): ReadCounts {
  let counts = countsOf.get(m)
  if (counts == null) countsOf.set(m, (counts = { whole: 0, parts: 0 }))
  return counts
}

/** The reads made on one scenario's phone so far. A sweep runs several beside each other. */
export function readCounts(m: object): ReadCounts {
  return { ...counted(m) }
}

/** The page's time was up before the phone had answered. */
class PageTimeUp extends Error {}

/**
 * The error of a call ended by its limit, told in the log at once. One that
 * is never answered, whichever limit ended it, is the harness's error, not a
 * failed check: the phone's next call would wait behind it, and after a
 * `HarnessError` the run ends without reading the phone again. Only a call the
 * page's time cut short (`stuckMs`) leaves the check failed.
 */
function unanswered(call: string, given: number, started: number): Error {
  const took = seconds(Date.now() - started)
  const error =
    given < Math.min(limits.readMs, limits.stuckMs)
      ? new PageTimeUp(
          `${call} was cut off after ${took}: the time for reading the page was up`
        )
      : new HarnessError(`${call} gave no answer in ${took}`)
  progress(error.message)
  return error
}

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
    counted(m).whole++
    try {
      const nodes = flatten((await m.hierarchy({ signal })) as ViewNode)
      const took = Date.now() - started
      if (took >= limits.slowMs)
        progress(`hierarchy() took ${seconds(took)}, ${nodes.length} nodes`)
      return nodes
    } catch (error) {
      if (signal.aborted) throw unanswered('hierarchy()', given, started)
      const took = seconds(Date.now() - started)
      progress(`hierarchy() failed after ${took}: ${reasonOf(error)}`)
      if (read === 8) throw error
      if (Date.now() >= until)
        throw new PageTimeUp(
          `hierarchy() failed ${read} times until the page's time was up, last: ${reasonOf(error)}`
        )
    }
  }
}

/** Reads until two agree half a second apart: a fling has stopped. */
export async function settled(m: any): Promise<ViewNode[]> {
  const started = Date.now()
  const until = started + limits.settleMs
  let last: string | undefined
  let reads = 0
  let why = ''
  try {
    while (reads < 17 && Date.now() < until) {
      if (reads > 0) await pause(500)
      const now = await all(m, until)
      reads++
      const page = JSON.stringify(now)
      if (page === last) return now
      last = page
    }
  } catch (error) {
    if (!(error instanceof PageTimeUp)) throw error
    why = `; last: ${error.message}`
  }
  return expect.fail(
    `The screen never settled: ${reads} hierarchy() reads in ${seconds(Date.now() - started)}, no two in a row alike${why}`
  )
}

/**
 * One part of a page, as Mason looks for it. An iPhone's Mason answers for the
 * first element whose words contain `text`, so a text must be in no other
 * element of the page.
 */
export type Part = { id: string } | { text: string }

const nameOf = (part: Part): string => ('id' in part ? part.id : part.text)

/** Whether a call failed because Mason or the phone's node was away (`HUB_OUTAGE_CODES`). */
function hubAway(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code
  return code === 'DAEMON_UNAVAILABLE' || code === 'PEER_UNAVAILABLE'
}

/** Where a page's tree has the part, the first of them. */
function partIn(nodes: ViewNode[], part: Part): Bounds | undefined {
  return nodes.find(
    node =>
      node.bounds != null &&
      ('id' in part ? node.id === part.id : node.text === part.text)
  )?.bounds
}

/**
 * Where one part of the page is now, asked of the phone by its id or text:
 * on an iPhone's long page less than half of a whole read. Undefined where
 * Mason does not find it. A call that is never answered fails, and so does one
 * the hub was away for: the runner sends no step again, and ends the run as it
 * does for any other.
 */
export async function placeOn(
  m: any,
  part: Part,
  until = Date.now() + limits.settleMs
): Promise<Bounds | undefined> {
  const call = `assertVisible(${nameOf(part)})`
  const started = Date.now()
  const given = Math.max(1, Math.min(limits.readMs, until - started))
  const signal = AbortSignal.timeout(given)
  counted(m).parts++
  try {
    const step = await m.assertVisible(
      { ...part, timeout: limits.partMs },
      { signal }
    )
    const took = Date.now() - started
    if (took >= limits.slowMs) progress(`${call} took ${seconds(took)}`)
    return step?.element?.bounds
  } catch (error) {
    if (signal.aborted) throw unanswered(call, given, started)
    if (hubAway(error)) throw error
    const took = seconds(Date.now() - started)
    progress(`${call} failed after ${took}: ${reasonOf(error)}`)
    return undefined
  }
}

/** One look at the page, for a step that only decides the next move. */
export async function glance(phone: Phone): Promise<ViewNode[]> {
  return phone.android ? await settled(phone.m) : await all(phone.m)
}

/** How far a part that stands still may be from where the tree had it, in points. */
const STILL = 1

const still = (one: Bounds, other: Bounds): boolean =>
  (['x', 'y', 'width', 'height'] as const).every(
    side => Math.abs(one[side] - other[side]) <= STILL
  )

const placed = (bounds: Bounds | undefined): string =>
  bounds == null
    ? 'nowhere'
    : `${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`

/**
 * The page once `part`, the row a check is about, stands still. An iPhone
 * reads a long page for some 40 s, so there it is read once (or not at all,
 * given the `nodes` just read) and the part alone is asked for after it: where
 * it is still in the tree's place, the page stood still in between. Mason
 * answers only for a part it finds on the screen, so while the tree has it
 * elsewhere, or nowhere, the page settles on two whole reads alike, and the
 * caller's check says where the part is.
 */
export async function settledOn(
  phone: Phone,
  part: Part,
  nodes?: ViewNode[]
): Promise<ViewNode[]> {
  const { m, android } = phone
  // Every tree an Android scenario holds has settled already.
  if (android) return nodes ?? (await settled(m))
  const until = Date.now() + limits.settleMs
  let told: Bounds | undefined
  let seen: Bounds | undefined
  let why = ''
  try {
    let tree = nodes ?? (await all(m, until))
    while (Date.now() < until) {
      told = partIn(tree, part)
      if (told != null && reachesScreen(told, screenOf(tree))) {
        seen = await placeOn(m, part, until)
        if (seen != null && still(told, seen)) return tree
        tree = await all(m, until)
      } else {
        seen = undefined
        await pause(500)
        const again = await all(m, until)
        if (JSON.stringify(again) === JSON.stringify(tree)) return again
        tree = again
      }
    }
  } catch (error) {
    if (!(error instanceof PageTimeUp)) throw error
    why = `; last: ${error.message}`
  }
  return expect.fail(
    `${nameOf(part)} never stood still in ${seconds(limits.settleMs)}: the page had it at ${placed(told)}, then it was at ${placed(seen)}${why}`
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
 * while it still shows: a tap during the slide lands where the option was. One
 * look that still holds the option after a tap may have caught the sheet
 * sliding away, so nothing is tapped from it before the option has stood still.
 * No other element's words may contain the option's (`Part`).
 */
export async function choose(phone: Phone, text: string): Promise<void> {
  const { m } = phone
  await visible(m, text)
  let seen: ViewNode[] | undefined
  for (let taps = 0; ; taps++) {
    const option = partIn(await settledOn(phone, { text }, seen), { text })
    if (option == null) {
      if (taps === 0) expect.fail(`${text} went before it was tapped`)
      return
    }
    if (taps === 3) expect.fail(`${text} still shows after three taps`)
    await tapAt(m, option)
    await pause(700)
    seen = await glance(phone)
    if (partIn(seen, { text }) == null) return
  }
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
