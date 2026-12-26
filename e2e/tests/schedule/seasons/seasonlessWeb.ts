import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { MOTION_FRAMES_GAP, pageFor } from '../../../core/masonGap'
import { checkMotion, type MotionReport } from '../../../core/motion'
import type { HarnessContext, WebSession } from '../../../core/spec'
import { expression, waitForExpression } from '../../../core/webReads'
import { scriptLiteral } from '../../../rigs/pageScript'
import { visit } from '../divisions/divisionWeb'

/**
 * The `seasonless-league` world on the web, for
 * `schedule/seasons/seasonless-divisions`: its names (each league, division
 * and team name ends in the world's nonce; seasons are named plainly), a
 * browser signed in as one of its people, the steps a person takes as
 * maestro-d commands, and each state change, which a `-motion` scenario wraps
 * in `checkMotion`. The page is only read, each read a Mason script
 * (`core/webReads.ts`), so all but those checks run on a mesh browser.
 */

export const WORLD = 'seasonless-league'

/** A phone, as the proving artifacts are framed, and a desktop window. */
export const PHONE = { width: 390, height: 844 }
export const WIDE = { width: 1280, height: 800 }

/** The seeded world, as a scenario reads it. */
export interface Seasonless {
  ctx: HarnessContext
  world: FixtureManifest
  ids: Record<string, string>
  /** A league, division or team name as the world wrote it: `Majors <nonce>`. */
  n: (name: string) => string
  /** Whether the scenario checks its state changes with `checkMotion`. */
  motion: boolean
}

export async function seasonlessOf(
  ctx: HarnessContext,
  motion = false
): Promise<Seasonless> {
  const world = await ctx.fixture(WORLD)
  return {
    ctx,
    world,
    ids: world.ids,
    n: name => `${name} ${world.nonce}`,
    motion
  }
}

/** A signed-in browser and the motion checks run in it. */
export interface Session {
  ctx: HarnessContext
  web: WebSession
  /** Whether `motion` checks each change, or only makes it. */
  checked: boolean
  reduced: boolean
  reports: MotionReport[]
}

/**
 * A browser of `size` signed in as `role`, Reduce Motion on with `reduced`,
 * taking touches with `touch` (a phone's screen, and a mobile page). When the
 * scenario checks motion it needs the puppeteer page, so a mesh browser's row
 * is Blocked here, naming the gap, before any step is taken.
 */
export async function session(
  w: Seasonless,
  role: string,
  size: { width: number; height: number },
  { reduced = false, touch = false } = {}
): Promise<Session> {
  const { ctx } = w
  const web = await ctx.browser(size, {
    ...(reduced ? { reducedMotion: true } : {}),
    ...(touch ? { touch: size } : {})
  })
  if (w.motion) pageFor(web, MOTION_FRAMES_GAP)
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn(role, web.m)
  return { ctx, web, checked: w.motion, reduced, reports: [] }
}

/**
 * Makes a state change, and waits for the page to come to rest. In a scenario
 * that checks motion it is wrapped in `checkMotion`: its report, and its strip
 * (drawn even when clean, as the change's proof), in the run's `motion`
 * directory. A flag is kept for `motionClean` to judge at the end, so one run
 * records every change.
 */
export async function motion(
  s: Session,
  label: string,
  act: () => Promise<unknown>,
  ignore: Array<string | RegExp> = [],
  options: { settledOk?: boolean } = {}
): Promise<void> {
  await overlayScrollbars(s.web, async () => {
    if (s.checked) await checked(s, label, act, ignore, options)
    else {
      await act()
      await settle(s.web)
    }
  })
}

/**
 * Scrollbars overlay the page through `act`, as they do on a phone and a
 * Mac: a page that grows past the window there moves nothing, where the rig's
 * classic scrollbar would narrow every row by its width. Taken away again
 * after, so screenshots and goldens see the page as it is. Scroll anchoring
 * is off through it too, as a phone's scroll view has none: Chromium would
 * scroll the page by what grows above the window.
 */
export async function overlayScrollbars<T>(
  web: WebSession,
  act: () => Promise<T>
): Promise<T> {
  await web.m.evalBrowserScript({
    script: `(function () {
    var style = document.createElement('style')
    style.id = 'e2e-overlay-scrollbars'
    style.textContent = '*{scrollbar-width:none;overflow-anchor:none}*::-webkit-scrollbar{display:none}'
    document.head.appendChild(style)
  })()`
  })
  // A few frames for the page to lay out without them.
  await new Promise(resolve => setTimeout(resolve, 100))
  try {
    return await act()
  } finally {
    await web.m.evalBrowserScript({
      script: `(function () {
      var style = document.getElementById('e2e-overlay-scrollbars')
      if (style) style.remove()
    })()`
    })
  }
}

async function checked(
  s: Session,
  label: string,
  act: () => Promise<unknown>,
  ignore: Array<string | RegExp>,
  options: { settledOk?: boolean }
): Promise<void> {
  const report = await checkMotion(
    pageFor(s.web, MOTION_FRAMES_GAP),
    s.reduced ? `${label} (reduced)` : label,
    act,
    {
      dir: s.ctx.artifact('motion'),
      reducedMotion: s.reduced,
      stripAlways: true,
      // A sheet's modal is a transparent frame the size of the window, there
      // at once while its sheet slides and its scrim fades: nothing drawn
      // pops. The sheet's own motion is still checked.
      ignore: ['[dialog]', ...ignore]
    }
  )
  s.reports.push(
    options.settledOk === true ? { ...report, changed: true } : report
  )
}

/** No motion check of the session flagged anything, and each saw its change. */
export function motionClean(s: Session): void {
  const flagged = s.reports.filter(report => report.flags.length > 0)
  expect(
    flagged.map(
      report =>
        `${report.label}: ${report.flags.map(flag => flag.detail).join('; ')}`
    ),
    'motion flags'
  ).deep.equals([])
  const unseen = s.reports.filter(report => !report.changed)
  expect(
    unseen.map(report => report.label),
    'motion checks that saw no change'
  ).deep.equals([])
}

/** What a button or tab is matched on: its label or its text, any case. */
export interface Named {
  exact?: string[]
  startsWith?: string[]
}

/**
 * The page function that finds the last shown button or tab, outside the
 * navigation sidebar, named as `named` says: a sheet is drawn after the
 * screen it covers. Plain ES5, as maestro-d runs it as given.
 */
const FIND_NAMED = `function (named) {
  var lower = function (list) {
    return (list || []).map(function (s) { return s.toLowerCase() })
  }
  var exact = lower(named.exact)
  var starts = lower(named.startsWith)
  var fits = function (name) {
    return exact.indexOf(name) >= 0 ||
      starts.some(function (s) { return name.indexOf(s) === 0 })
  }
  var nodes = document.querySelectorAll('[role="button"], [role="tab"], [role="radio"]')
  var found = null
  for (var i = 0; i < nodes.length; i++) {
    var node = nodes[i]
    if (node.getClientRects().length === 0) continue
    if (node.closest('[data-testid="navigation-sidebar"]') !== null) continue
    if (node.getAttribute('aria-disabled') === 'true') continue
    // A copy on its way out, or a page sliding in, takes no tap yet.
    if (window.getComputedStyle(node).pointerEvents === 'none') continue
    var label = (node.getAttribute('aria-label') || '').trim().toLowerCase()
    var text = String(node.innerText).trim().toLowerCase()
    if (fits(label) || fits(text)) found = node
  }
  return found
}`

/** Gives `css` the keyboard's focus, as a Tab to it would. */
export async function focus(web: WebSession, css: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `document.querySelector(${scriptLiteral(css)}).focus()`
  })
}

/** Waits for the button `named` describes, and presses it through maestro-d. */
export async function press(web: WebSession, named: Named): Promise<void> {
  const find = `(${FIND_NAMED})(${scriptLiteral(named)})`
  await waitForExpression(web, `${find} !== null`, { timeout: 20000 })
  // Under the tab bar or past the fold, it is brought to the middle first.
  await web.m.evalBrowserScript({
    script: `var node = ${find}
      if (node !== null) {
        var box = node.getBoundingClientRect()
        var hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        if (hit === null || (hit !== node && !node.contains(hit)))
          node.scrollIntoView({ block: 'center', inline: 'center' })
        node.setAttribute('data-e2e-tap', 'named')
      }`
  })
  try {
    await web.m.tapOn({ css: '[data-e2e-tap="named"]', timeout: 15000 })
  } finally {
    await web.m.evalBrowserScript({
      script: `for (const n of document.querySelectorAll('[data-e2e-tap]')) n.removeAttribute('data-e2e-tap')`
    })
  }
}

/**
 * Scrolls the button or tab named `name` to the middle at once, before a
 * motion check that presses it, so the check sees the press and not the
 * scroll.
 */
export async function bringIntoView(
  web: WebSession,
  name: string
): Promise<void> {
  const find = `(${FIND_NAMED})(${scriptLiteral({ exact: [name] })})`
  await waitForExpression(web, `${find} !== null`, { timeout: 20000 })
  await web.m.evalBrowserScript({
    script: `var node = ${find}
      if (node !== null) node.scrollIntoView({ block: 'center', inline: 'center' })`
  })
}

/** Presses the button, tab or radio row labelled or reading exactly `name`. */
export async function pressNamed(web: WebSession, name: string): Promise<void> {
  await press(web, { exact: [name] })
}

/** Waits for a shown button or tab named `name`. */
export async function offered(
  web: WebSession,
  name: string,
  timeout = 30000
): Promise<void> {
  await waitForExpression(
    web,
    `(${FIND_NAMED})(${scriptLiteral({ exact: [name] })}) !== null`,
    { timeout }
  )
}

/** Whether a shown button or tab is named `name` now. */
export async function hasNamed(
  web: WebSession,
  name: string
): Promise<boolean> {
  return await expression(
    web,
    `(${FIND_NAMED})(${scriptLiteral({ exact: [name] })}) !== null`
  )
}

/** The root of the screen on top, in page functions. */
const TOP = `(document.querySelector('[data-scene-role="top"]') || document.body)`

/**
 * What the screen on top and what is drawn over it (a sheet, the toast, the
 * header) show, as text: everything but the screens it covers.
 */
const TEXT_ON_TOP = `(function () {
  var parts = []
  var walk = function (el) {
    var role = el.getAttribute('data-scene-role')
    if (role === 'covered') return
    if (role !== null || el.querySelector('[data-scene-role]') === null) {
      parts.push(el.innerText)
      return
    }
    for (var i = 0; i < el.children.length; i++) walk(el.children[i])
  }
  walk(document.body)
  return parts.join('\\n')
})()`

/**
 * The names of the shown elements on top or over it, in page order: each
 * one's label, or a button's or tab's text when it has none.
 */
const NAMES_ON_TOP = `Array.from(document.querySelectorAll('[aria-label], [role="button"], [role="tab"]')).filter(function (n) {
  return n.closest('[data-scene-role="covered"]') === null && n.getClientRects().length > 0
}).map(function (n) {
  return n.getAttribute('aria-label') || String(n.innerText).trim()
})`

/**
 * Waits for `text` among what the screen on top and what covers it show, or
 * its absence, in any case: section titles are drawn in capitals.
 */
export async function shows(
  web: WebSession,
  text: string,
  not = false,
  timeout = 30000
): Promise<void> {
  await waitForExpression(
    web,
    `${TEXT_ON_TOP}.toLowerCase().includes(${scriptLiteral(
      text.toLowerCase()
    )}) !== ${String(not)}`,
    { timeout }
  )
}

/**
 * Everything the screen on top and what covers it show, as text, in lower
 * case: section titles are drawn in capitals.
 */
export async function topText(web: WebSession): Promise<string> {
  return String(await expression(web, TEXT_ON_TOP)).toLowerCase()
}

/** Waits for a shown element on top or over it labelled exactly `label` (a button or tab with no label: reading it), or its absence. */
export async function labelled(
  web: WebSession,
  label: string,
  not = false,
  timeout = 30000
): Promise<void> {
  await waitForExpression(
    web,
    `${NAMES_ON_TOP}.includes(${scriptLiteral(label)}) !== ${String(not)}`,
    { timeout }
  )
}

/** The shown labels on top or over it among `wanted`, in page order. */
export async function labelsOnTop(
  web: WebSession,
  wanted: (label: string) => boolean
): Promise<string[]> {
  const labels = await expression<string[]>(web, NAMES_ON_TOP)
  return labels.filter(wanted).filter((l, i, all) => all.indexOf(l) === i)
}

/**
 * The page's main tab strip on top, in page functions: its first tab list,
 * the hero's, not a list's own pills below it.
 */
const STRIP = `(${TOP}.querySelector('[role="tablist"]') || ${TOP})`

/** The texts of the main strip's tabs on top, and which is selected. */
export async function tabsOnTop(
  web: WebSession
): Promise<{ names: string[]; selected: string[] }> {
  return await expression(
    web,
    `(() => {
    const names = []
    const selected = []
    for (const node of Array.from(${STRIP}.querySelectorAll('[role="tab"]'))) {
      const name = String(node.textContent).trim()
      names.push(name)
      if (node.getAttribute('aria-selected') === 'true') selected.push(name)
    }
    return { names, selected }
  })()`
  )
}

/** Waits until the main tab strip on top reads `names`. */
export async function tabsRead(
  web: WebSession,
  names: string[]
): Promise<void> {
  await waitForExpression(
    web,
    `Array.from(${STRIP}.querySelectorAll('[role="tab"]'))
      .map(n => String(n.textContent).trim()).join('|') === ${scriptLiteral(names.join('|'))}`,
    { timeout: 30000 }
  )
}

/** Opens a route of the stack's web app and waits for `text` on it. */
export async function open(
  s: Session,
  path: string,
  text: string
): Promise<void> {
  await visit(s.ctx, s.web, path)
  await shows(s.web, text)
  await settle(s.web)
}

/**
 * Waits until what the screen shows has held still for 800 ms, so the reads
 * a screen makes as it opens (its gear, its counts) are in before a check.
 */
export async function settle(web: WebSession): Promise<void> {
  await web.m.waitForAnimationToEnd()
  let last = ''
  let since = Date.now()
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const now = String(
      await expression(
        web,
        `${TEXT_ON_TOP} + '|' + document.querySelectorAll('[aria-label]').length`
      )
    )
    if (now !== last) {
      last = now
      since = Date.now()
    } else if (Date.now() - since >= 800) break
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  await web.m.waitForAnimationToEnd()
}

/** Saves what the browser shows as a proving artifact in the run's directory. */
export async function shot(s: Session, file: string): Promise<void> {
  await s.web.m.waitForAnimationToEnd()
  await s.web.m.takeScreenshot(s.ctx.artifact(file))
}

/** Scrolls the element labelled `label` (or reading it) into the middle. */
export async function into(web: WebSession, label: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const all = Array.from(document.querySelectorAll('[aria-label], [role="button"], [role="tab"]'))
      const node = all.reverse().find(n => n.getClientRects().length > 0 &&
        (n.getAttribute('aria-label') === ${scriptLiteral(label)} ||
         String(n.innerText).trim() === ${scriptLiteral(label)}))
      if (node) node.scrollIntoView({ block: 'center', inline: 'center' })`
  })
  await web.m.waitForAnimationToEnd()
}

/**
 * The bounds of each shown element labelled one of `labels`, by label: in the
 * window, or its place `onPage`, however far the page is scrolled (a press
 * scrolls its button into view, which moves no row of the page).
 */
export async function boundsOf(
  web: WebSession,
  labels: string[],
  onPage = false
): Promise<Record<string, number[]>> {
  return await expression(
    web,
    `(() => {
    const out = {}
    for (const label of ${scriptLiteral(labels)}) {
      const node = Array.from(document.querySelectorAll('[aria-label]')).find(
        n => n.getAttribute('aria-label') === label && n.getClientRects().length > 0)
      if (node) {
        const b = node.getBoundingClientRect()
        let scrolled = 0
        for (let up = ${onPage ? 'node.parentElement' : 'null'}; up != null; up = up.parentElement)
          scrolled += up.scrollTop
        out[label] = [b.x, b.y + scrolled, b.width, b.height].map(Math.round)
      }
    }
    return out
  })()`
  )
}

/** Waits for the kind pill on the hero (`KindPill`) to read `kind`. */
export async function kindPill(
  web: WebSession,
  kind: 'League' | 'Season' | 'Division' | 'Team'
): Promise<void> {
  await waitForExpression(
    web,
    `Array.from(${TOP}.querySelectorAll('[data-testid="hero-kind-pill"]')).some(n =>
      n.getAttribute('aria-label') === ${scriptLiteral(kind)} && n.getClientRects().length > 0)`,
    { timeout: 30000 }
  )
}

/**
 * Whether the hero's kind pill sits left of its gear (the shown element
 * `gear` selects), on one line: the pill's right edge before the gear's
 * left, their middles within a few pixels.
 */
export async function pillBeforeGear(
  web: WebSession,
  gear: string
): Promise<boolean> {
  return await expression(
    web,
    `(() => {
    const pill = Array.from(${TOP}.querySelectorAll('[data-testid="hero-kind-pill"]'))
      .find(n => n.getClientRects().length > 0)
    const cog = Array.from(${TOP}.querySelectorAll(${scriptLiteral(gear)}))
      .find(n => n.getClientRects().length > 0)
    // The button named, or the one inside the wrapper named. Its first child
    // is the disc: the button itself lies over the pill's end.
    const button = cog && (cog.matches('[role="button"]')
      ? cog : cog.querySelector('[role="button"]'))
    const disc = button && button.firstElementChild
    if (!pill || !disc) return false
    const p = pill.getBoundingClientRect()
    const g = disc.getBoundingClientRect()
    // Left of it, in its row: the two overlap from top to bottom.
    return p.right <= g.left + 1 && p.top < g.bottom && p.bottom > g.top
  })()`
  )
}

/**
 * Drags the division card named `moving` by its grip onto the top edge of
 * the one named `onto` (`RosterDrag` in Sort mode), as season-with-divisions
 * does.
 */
export async function dragAbove(
  web: WebSession,
  moving: string,
  onto: string
): Promise<void> {
  const points = await expression<{ from: number[]; to: number[] } | null>(
    web,
    `(() => {
    const root = ${TOP}
    const card = name => Array.from(root.querySelectorAll('[data-roster-target]')).find(
      node => node.querySelector('[aria-label="Open ' + name + '"]') !== null ||
        String(node.innerText).split('\\n').map(l => l.trim()).includes(name))
    const lifted = card(${scriptLiteral(moving)})
    const target = card(${scriptLiteral(onto)})
    if (!lifted || !target) return null
    const grip = lifted.querySelector('[data-roster-grip]')
    if (!grip) return null
    const g = grip.getBoundingClientRect()
    const t = target.getBoundingClientRect()
    return { from: [g.x + g.width / 2, g.y + g.height / 2], to: [t.x + t.width / 2, t.y + 3] }
  })()`
  )
  expect(points, `grips for ${moving} and ${onto}`).not.equals(null)
  await web.m.dragAndDrop({
    from: { point: points!.from.map(Math.round).join(',') },
    to: { point: points!.to.map(Math.round).join(',') },
    holdDuration: 200,
    duration: 1000
  })
  await waitForExpression(
    web,
    `document.querySelector('[data-testid="Roster dragged card"]') === null`,
    { timeout: 15000 }
  )
}

/** Where on a row a drop is released, or below the last row of the list. */
export type DropAt = 'upper' | 'lower' | 'below'

/** The names of a Sort's rows on top, in their order, among `names`. */
export async function sortedNames(
  web: WebSession,
  names: string[]
): Promise<string[]> {
  const drawn = await expression<string[][]>(
    web,
    `(() => {
    const root = ${TOP}
    return Array.from(root.querySelectorAll('[data-roster-target^="division-"]'))
      .map(node => String(node.innerText).split('\\n').map(l => l.trim()))
  })()`
  )
  return drawn
    .map(lines => names.find(name => lines.includes(name)))
    .filter((name): name is string => name != null)
}

/** The box of the row named `name` on top, as it is drawn now. */
async function rowBox(
  web: WebSession,
  name: string
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await expression<{
    x: number
    y: number
    width: number
    height: number
  } | null>(
    web,
    `(() => {
    const root = ${TOP}
    const row = Array.from(root.querySelectorAll('[data-roster-target^="division-"]')).find(
      node => String(node.innerText).split('\\n').map(l => l.trim()).includes(${scriptLiteral(name)}))
    if (!row) return null
    const { x, y, width, height } = row.getBoundingClientRect()
    return { x, y, width, height }
  })()`
  )
  expect(box, `the row ${name}`).not.equals(null)
  return box!
}

/**
 * Lifts `moving` by its grip and drops it on `onto`, aimed at where that row
 * is drawn: the lifted row is held off the list, over no row, until its place
 * has closed, and only then is the target measured.
 */
export async function dropOn(
  web: WebSession,
  moving: string,
  onto: string,
  at: DropAt,
  pointerType: 'mouse' | 'touch'
): Promise<void> {
  const { m } = web
  const lifted = await rowBox(web, moving)
  const y = Math.round(lifted.y + lifted.height / 2)
  const pause = async (ms: number): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
  await m.pointerDown({ x: Math.round(lifted.x + 26), y, pointerType })
  await m.pointerMove({ x: Math.round(lifted.x + 40), y, pointerType })
  await m.pointerMove({ x: 2, y, pointerType })
  await pause(500)
  const target = await rowBox(web, onto)
  const x = Math.round(target.x + target.width / 2)
  // A third down its upper half, and just inside its lower edge.
  const aim =
    at === 'upper'
      ? target.y + target.height * 0.3
      : target.y + target.height - 4
  await m.pointerMove({ x, y: Math.round(aim), pointerType })
  await pause(400)
  if (at === 'below') {
    // The gap has opened below the last row: into the middle of it.
    const gap = Math.round(target.y + target.height + lifted.height / 2)
    await m.pointerMove({ x, y: gap, pointerType })
    await pause(400)
  }
  await m.pointerUp({ pointerType })
  await waitForExpression(
    web,
    `document.querySelector('[data-testid="Roster dragged card"]') === null`,
    { timeout: 15000 }
  )
  await pause(300)
}
