import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { keyboardShowing } from '../../core/keyboard'
import type { HarnessContext } from '../../core/spec'
import { readTextField } from '../../core/typeInto'
import {
  type Bounds,
  byId,
  scaleOf,
  screenOf,
  type ViewNode
} from '../app-shell/longListsLogic'
import type { Phone } from '../app-shell/longListsPhone'
import {
  all,
  openPath,
  openPhone,
  pause,
  settled,
  tapAt
} from '../app-shell/longListsPhone'

/**
 * What the season and division phone scenarios share over the
 * `seasonless-league` world: a signed-in phone, and reading, waiting for,
 * scrolling to and tapping what its screen shows by name. The time limits
 * here only end a wait that would never end; none is what a check is about.
 */

/** How long anything may take to come on screen before it never will. */
const PATIENCE_MS = 30000

export interface SeasonsPhone {
  ctx: HarnessContext
  phone: Phone
  world: Awaited<ReturnType<HarnessContext['fixture']>>
  ids: Record<string, string>
  /** One of the world's names, as this run's world holds it. */
  n: (name: string) => string
  /** What was checked, in order: the run's text evidence. */
  lines: string[]
}

/**
 * Runs `steps` on the phone signed in as `role`, after `before` has readied
 * the world, and keeps what they checked as `<name>-<platform>.txt`.
 */
export async function onPhone(
  ctx: HarnessContext,
  name: string,
  role: string,
  steps: (run: SeasonsPhone) => Promise<void>,
  before: (run: Omit<SeasonsPhone, 'phone'>) => Promise<void> = async () => {}
): Promise<void> {
  const world = await ctx.fixture('seasonless-league')
  const lines: string[] = []
  const given = {
    ctx,
    world,
    ids: world.ids,
    n: (one: string): string => `${one} ${world.nonce}`,
    lines
  }
  await before(given)
  const phone = await openPhone(ctx)
  try {
    await ctx.signIn(role, phone.m)
    await steps({ ...given, phone })
  } finally {
    writeFileSync(
      ctx.artifact(`${name}-${phone.platform}.txt`),
      `${lines.join('\n')}\n`
    )
  }
}

/** Notes a check in the run's evidence, and fails the scenario on a false one. */
export function check(run: SeasonsPhone, ok: boolean, message: string): void {
  run.lines.push(`${ok ? 'ok' : 'FAIL'}: ${message}`)
  expect(ok, message).equals(true)
}

/** A picture of the screen, kept as `<name>-<platform>.png`. */
export async function picture(run: SeasonsPhone, name: string): Promise<void> {
  await run.phone.m.takeScreenshot(
    run.ctx.artifact(`${name}-${run.phone.platform}.png`)
  )
}

/** What a node is read as: its accessible name, else its text. */
export function wordsOf(node: ViewNode): string {
  const named = (node as { accessibilityText?: string }).accessibilityText
  return (named == null || named === '' ? (node.text ?? '') : named).trim()
}

/** The boxed nodes whose words are `name`, or match it, top to bottom. */
export function named(nodes: ViewNode[], name: string | RegExp): ViewNode[] {
  return nodes
    .filter(node => {
      const words = wordsOf(node)
      return (
        node.bounds != null &&
        node.bounds.height > 0 &&
        words !== '' &&
        (typeof name === 'string' ? words === name : name.test(words))
      )
    })
    .sort((a, b) => a.bounds!.y - b.bounds!.y)
}

export const bottomOf = (box: Bounds): number => box.y + box.height

/** Whether a box is wholly on the screen, from top to bottom. */
export function onScreen(nodes: ViewNode[], box: Bounds): boolean {
  const screen = screenOf(nodes)
  const slack = scaleOf(nodes)
  return box.y >= screen.y - slack && bottomOf(box) <= bottomOf(screen) + slack
}

/** The first of `name` wholly on the screen, if there is one. */
export function shownNow(
  nodes: ViewNode[],
  name: string | RegExp
): Bounds | undefined {
  return named(nodes, name).find(node => onScreen(nodes, node.bounds!))?.bounds
}

/** Reads the screen until `look` answers, and fails saying `what` never came. */
export async function until<T>(
  run: SeasonsPhone,
  what: string,
  look: (nodes: ViewNode[]) => T | undefined | false | Promise<T | undefined>
): Promise<T> {
  const end = Date.now() + PATIENCE_MS
  do {
    const found = await look(await all(run.phone.m))
    if (found != null && found !== false) {
      run.lines.push(`ok: ${what}`)
      return found
    }
    await pause(250)
  } while (Date.now() < end)
  run.lines.push(`FAIL: ${what}`)
  expect.fail(`never on the phone: ${what}`)
}

/** Waits until `name` is on the screen, and answers its place. */
export async function see(
  run: SeasonsPhone,
  name: string | RegExp
): Promise<Bounds> {
  return await until(run, `${String(name)} is on screen`, nodes =>
    shownNow(nodes, name)
  )
}

/** Waits until nothing on the screen reads `name`. */
export async function unseen(
  run: SeasonsPhone,
  name: string | RegExp
): Promise<void> {
  await until(
    run,
    `${String(name)} is off the screen`,
    nodes => shownNow(nodes, name) == null
  )
}

/** Taps `name` where it stands once the screen is still. */
export async function press(
  run: SeasonsPhone,
  name: string | RegExp
): Promise<void> {
  await see(run, name)
  const box = shownNow(await settled(run.phone.m), name)
  if (box == null) expect.fail(`${String(name)} left before it was tapped`)
  await tapAt(run.phone.m, box)
}

/** Opens a page by its own link from a stopped app, and waits for `name`. */
export async function open(
  run: SeasonsPhone,
  path: string,
  name: string | RegExp
): Promise<void> {
  await openPath(run.phone, path)
  await see(run, name)
}

/** The top of the app's tab bar where it draws one, else the screen's foot. */
export function footOf(nodes: ViewNode[]): number {
  const screen = screenOf(nodes)
  const tab = byId(nodes, 'tab-home')?.bounds
  // A tablet's tabs are in its header.
  return tab != null && tab.y > screen.y + screen.height / 2
    ? tab.y
    : bottomOf(screen)
}

/** What scrolling needs of a run: its phone, and where it notes its checks. */
export interface ScrollRun {
  phone: Pick<Phone, 'm'>
  lines: string[]
}

/** One stroke of a finger up the page (or down it), from `from` to `to`. */
export async function stroke(
  run: Pick<ScrollRun, 'phone'>,
  from: number,
  to: number
): Promise<void> {
  await run.phone.m.swipe({
    start: `50%, ${from}%`,
    end: `50%, ${to}%`,
    duration: 600
  })
}

/** More strokes than any page of the world is long. */
const MOST_STROKES = 40

/**
 * Scrolls the page, on to its end and then back to its top, until `name`
 * stands clear above `foot` (the tab bar unless given). Fails when nowhere
 * on the page leaves it uncovered. A stroke keeps to the screen's upper
 * half, which no keyboard reaches.
 */
export async function bringClear(
  run: ScrollRun,
  name: string | RegExp,
  foot: (nodes: ViewNode[]) => number = footOf
): Promise<Bounds> {
  const { m } = run.phone
  let before = ''
  let back = false
  for (let strokes = 0; strokes <= MOST_STROKES; strokes++) {
    const nodes = await settled(m)
    const box = named(nodes, name).find(
      node =>
        onScreen(nodes, node.bounds!) && bottomOf(node.bounds!) <= foot(nodes)
    )?.bounds
    if (box != null) {
      run.lines.push(`ok: ${String(name)} scrolls clear`)
      return box
    }
    const now = JSON.stringify(nodes)
    if (now === before) {
      if (back) break
      back = true
    }
    before = now
    await (back ? stroke(run, 25, 42) : stroke(run, 42, 20))
  }
  run.lines.push(`FAIL: ${String(name)} scrolls clear`)
  expect.fail(`${String(name)} never scrolled clear of what covers the page`)
}

/**
 * Taps `name`, scrolled clear, until the screen answers `look`: a button
 * still busy with a read takes no tap.
 */
export async function pressUntil<T>(
  run: SeasonsPhone,
  name: string | RegExp,
  what: string,
  look: (nodes: ViewNode[]) => T | undefined | false
): Promise<T> {
  const { m } = run.phone
  for (let attempt = 0; attempt < 3; attempt++) {
    await tapAt(m, await bringClear(run, name))
    for (let read = 0; read < 8; read++) {
      const found = look(await all(m))
      if (found != null && found !== false) {
        run.lines.push(`ok: ${what}`)
        return found
      }
      await pause(500)
    }
    if (named(await all(m), name).length === 0) break
  }
  return await until(run, what, look)
}

/** Scrolls the page to its end, and answers the still screen there. */
export async function toEnd(run: SeasonsPhone): Promise<ViewNode[]> {
  let nodes = await settled(run.phone.m)
  for (let strokes = 0; strokes < MOST_STROKES; strokes++) {
    await stroke(run, 42, 15)
    const next = await settled(run.phone.m)
    if (JSON.stringify(next) === JSON.stringify(nodes)) return next
    nodes = next
  }
  expect.fail('The page never ended')
}

/** Whether the keyboard is up, or nothing where the phone cannot say. */
export async function keyboardUp(
  run: SeasonsPhone
): Promise<boolean | undefined> {
  return await keyboardShowing(run.phone.m)
}

/** What a text field on the screen holds, by its id. */
export async function fieldText(
  run: SeasonsPhone,
  id: string
): Promise<string | undefined> {
  const { m, android } = run.phone
  return android ? byId(await all(m), id)?.text : await readTextField(m, id)
}
