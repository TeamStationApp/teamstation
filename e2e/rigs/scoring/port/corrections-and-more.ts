import type { FixtureManifest } from '../../../core/fixtures'
import type { HarnessContext, WebSession } from '../../../core/spec'
import type { Page } from '../../../core/web'
import {
  type FieldDriver,
  placeOffered,
  setTrajectory
} from '../../fieldPointer'
import { scriptLiteral } from '../../pageScript'
import { staying } from '../../staying'
import { tapPoint } from '../../tapPoint'
import {
  openScoringBrowser,
  type StrayRequests,
  strayRequests,
  type WatchOptions
} from '../scoringPage'
import { type WebScorer, webScorer } from '../webScorer'

/**
 * Whether a request is a write the scoring screen should not make: anything
 * but a read, outside the API, or one of the saves the screen owns (its
 * events, a side swap, a roster or guest player, an analytics event).
 */
export function unexpectedWrite(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')
    return false
  if (!path.startsWith('/api/')) return false
  return !(
    (method === 'POST' && path.endsWith('/events')) ||
    path.endsWith('/swap-sides') ||
    path.endsWith('/roster-players') ||
    path.endsWith('/guest-players') ||
    path === '/api/v1/analytics/events'
  )
}

/**
 * The scoring screen of the `scoring-field` world (Owls at Hawks, nine a
 * side, one scorer who keeps score for both) in the runner's own browser,
 * as the correction window, More and runner-draft specs drive it. Every
 * press, drag, key and tab is a Mason command; the page is only read,
 * and every wait is a condition with a deadline.
 */

/** The window the scoring tests were written for. */
export const SCORE_SIZE = { width: 1200, height: 900 }

export type Point = [number, number]

export interface Box {
  x: number
  y: number
  right: number
  bottom: number
  width: number
  height: number
}

/** One scorer on one game's scoring screen. */
export interface Desk {
  ctx: HarnessContext
  world: FixtureManifest
  session: WebSession
  scorer: WebScorer
  m: any
  page: Page
  field: FieldDriver
  /** The game's scoring path on the stack's web build. */
  scorePath: string
  /**
   * Writes to the API that are no save of the scorer's, as `METHOD /path`;
   * needs `observeNetwork`.
   */
  unexpected: StrayRequests
}

export interface GameOptions extends WatchOptions {
  size?: { width: number; height: number }
  /** A phone's touch screen at `size`, where the page takes touches. */
  touch?: boolean
  /** How the away pitcher, Jordan K., bats; the world has him switch-hit. */
  bats?: 'switch' | 'left' | 'right'
}

/** `label` as an exact aria-label selector. */
export function labelled(label: string): string {
  return `[aria-label=${JSON.stringify(label)}]`
}

/**
 * Seeds a fresh `scoring-field` world, signs its scorer in through the real
 * password form in a browser of its own and opens the game's scoring
 * screen, its field drawn and ready to read.
 */
export async function openGame(
  ctx: HarnessContext,
  options: GameOptions = {}
): Promise<Desk> {
  const world = await ctx.fixture('scoring-field')
  if (options.bats != null && options.bats !== 'switch') {
    const control = ctx.stack.control
    if (control == null) throw new Error('The stack has no control routes')
    await control.sql('update users set bats = $1 where id = $2', [
      options.bats,
      world.ids.awayUser1
    ])
  }
  const size = options.size ?? SCORE_SIZE
  const { observeNetwork, watchWrites } = options
  const { session, page } = await openScoringBrowser(ctx, size, {
    observeNetwork,
    ...(options.touch === true ? { touch: size } : {})
  })
  page.setDefaultTimeout(15000)
  const scorer = webScorer(session, ctx.stack.origin, {
    page,
    observeNetwork,
    watchWrites,
    watched: { ctx, world }
  })
  const unexpected = strayRequests(
    session,
    options,
    '`unexpected`',
    unexpectedWrite
  )
  await scorer.go('/')
  await ctx.signIn('scorer', session.m)
  const scorePath = `/games/${world.ids.game}/score`
  // Only the scoring screen's own writes count: the sign-in's are its form's.
  await unexpected.begin()
  await scorer.go(scorePath)
  const desk: Desk = {
    ctx,
    world,
    session,
    scorer,
    m: session.m,
    page,
    field: scorer.field(),
    scorePath,
    unexpected
  }
  await shown(desk, 'canvas[data-field-ready="true"]', 60000)
  return desk
}

/**
 * Runs `work` on a fresh game and closes its browser. A failed scenario's
 * browser stays up for the harness's evidence, which closes it itself.
 */
export async function withGame(
  ctx: HarnessContext,
  options: GameOptions,
  work: (desk: Desk) => Promise<void>
): Promise<void> {
  const desk = await openGame(ctx, options)
  await work(desk)
  await desk.scorer.finished()
  await desk.session.close()
}

/** Presses the visible, enabled control labelled `label`, once it is still. */
export async function press(desk: Desk, label: string): Promise<void> {
  await desk.scorer.click(label)
}

/**
 * Scrolls the control labelled `label` to the middle of its list, as a
 * finger scrolls a row out from under a sheet's footer, once it is there.
 */
export async function reach(desk: Desk, label: string): Promise<void> {
  await shown(desk, labelled(label))
  await desk.m.evalBrowserScript({
    script: `const all = Array.from(document.querySelectorAll(${scriptLiteral(labelled(label))})).filter(n => n.checkVisibility()); all[all.length - 1].scrollIntoView({ block: 'center' }); return ''`,
    output: 'reached'
  })
}

/**
 * The first point of a grid over the first match of `css` where a press
 * reaches it, not what is drawn over it, or null.
 */
export const UNCOVERED = `(css) => {
  const node = document.querySelector(css)
  if (node == null) return null
  const r = node.getBoundingClientRect()
  for (let fy = 0.1; fy < 1; fy += 0.1)
    for (let fx = 0.1; fx < 1; fx += 0.1) {
      const x = r.x + r.width * fx
      const y = r.y + r.height * fy
      if (node === document.elementFromPoint(x, y)) return [x, y]
    }
  return null
}`

/**
 * Taps the first match of `css` where nothing covers it: a backdrop round
 * the menus drawn over it, as a scorer taps outside them.
 */
export async function pressUncovered(desk: Desk, css: string): Promise<void> {
  await shown(desk, css)
  const at = (await desk.page.evaluate(
    `(${UNCOVERED})(${scriptLiteral(css)})`
  )) as Point | null
  if (at == null) throw new Error(`${css} is covered everywhere`)
  await desk.m.tapOnPoint(tapPoint({ x: at[0], y: at[1] }))
}

/** Waits until `css` is on the page, or fails after `timeout`. */
export async function shown(
  desk: Desk,
  css: string,
  timeout = 15000
): Promise<void> {
  await desk.page.waitForSelector(css, { timeout })
}

/** Waits until nothing visible matches `css`, or fails after `timeout`. */
export async function gone(
  desk: Desk,
  css: string,
  timeout = 15000
): Promise<void> {
  await desk.page.waitForSelector(css, { hidden: true, timeout })
}

/** Whether anything matches `css` now. */
export async function present(desk: Desk, css: string): Promise<boolean> {
  return (await desk.page.$(staying(css))) != null
}

/** Waits until the page script `test` is true, or fails after `timeout`. */
export async function until(
  desk: Desk,
  test: string,
  timeout = 15000
): Promise<void> {
  await desk.page.waitForFunction(test, { timeout })
}

/** `name` of the first match of `css`, or null. */
export async function attribute(
  desk: Desk,
  css: string,
  name: string
): Promise<string | null> {
  return (await desk.page.evaluate(
    `(() => { const n = document.querySelector(${scriptLiteral(css)}); return n == null ? null : n.getAttribute(${scriptLiteral(name)}) })()`
  )) as string | null
}

/** The Undo control's whole label: the last thing the screen did. */
export async function undoLabel(desk: Desk): Promise<string | null> {
  return await attribute(desk, '[aria-label^="Undo "]', 'aria-label')
}

/** Where the first match of `css` draws, in window points. */
export async function boxOf(desk: Desk, css: string): Promise<Box> {
  const box = (await desk.page.evaluate(
    `(() => { const n = document.querySelector(${scriptLiteral(css)}); if (n == null) return null; const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height } })()`
  )) as Box | null
  if (box == null) throw new Error(`Nothing on the page matches ${css}`)
  return box
}

/** The box of the first match of `css`, once two reads 100 ms apart agree. */
export async function stillBox(
  desk: Desk,
  css: string,
  timeout = 10000
): Promise<Box> {
  const end = Date.now() + timeout
  let last = await boxOf(desk, css)
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, 100))
    const next = await boxOf(desk, css)
    if (Math.hypot(next.x - last.x, next.y - last.y) < 0.5) return next
    if (Date.now() > end) throw new Error(`${css} never held still`)
    last = next
  }
}

/** The centre of the first match of `css`. */
export async function centreOf(desk: Desk, css: string): Promise<Point> {
  const box = await boxOf(desk, css)
  return [box.x + box.width / 2, box.y + box.height / 2]
}

/**
 * Computed style properties of the first match of `css`, or of its first
 * child with `child`: each name as `getComputedStyle` spells it.
 */
export async function styleOf(
  desk: Desk,
  css: string,
  names: string[],
  child = false
): Promise<Record<string, string>> {
  const style = (await desk.page.evaluate(
    `(() => { let n = document.querySelector(${scriptLiteral(css)}); if (n != null && ${child}) n = n.firstElementChild; if (n == null) return null; const s = getComputedStyle(n); return Object.fromEntries(${scriptLiteral(names)}.map(name => [name, s[name]])) })()`
  )) as Record<string, string> | null
  if (style == null) throw new Error(`Nothing on the page matches ${css}`)
  return style
}

/** Waits until the pitch buttons take a pitch again: the play is closed. */
export async function ready(desk: Desk, timeout = 30000): Promise<void> {
  await until(
    desk,
    `document.querySelector('[aria-label="Ball"]')?.getAttribute('aria-disabled') !== 'true'`,
    timeout
  )
}

/**
 * Scores a ball in play as `outcome`: Swing in Play, the outcome, the first
 * fielder the field offers dragged a little where he stands, and the
 * trajectory accepted as shown.
 */
export async function chooseHit(desk: Desk, outcome: string): Promise<void> {
  await press(desk, 'Swing in Play')
  await press(desk, outcome)
  await shown(desk, 'canvas[data-field-ready="true"]')
  await shown(
    desk,
    '[aria-label^="Tap or drag a player to where the ball was fielded"]'
  )
  await placeOffered(desk.field)
  await setTrajectory(desk.field)
}

/**
 * Opens the scoring menu and presses `item` once it is enabled: a tap
 * that lands as the screen redraws opens nothing, so it is pressed again
 * until the menu shows.
 */
export async function fromMenu(desk: Desk, item: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await press(desk, 'Open scoring menu')
    try {
      await shown(desk, labelled(item), 3000)
      break
    } catch (error) {
      if (attempt === 4) throw error
    }
  }
  // Overrides waits for the screen to settle (the field still loading),
  // which a busy machine stretches.
  await shown(desk, `${labelled(item)}:not([aria-disabled="true"])`, 90000)
  await press(desk, item)
}

/** Puts `player` on each base through Overrides, and applies it. */
export async function overrideBases(
  desk: Desk,
  bases: Array<['First base' | 'Second base' | 'Third base', string]>
): Promise<void> {
  await fromMenu(desk, 'Overrides')
  for (const [base, player] of bases) {
    for (let attempt = 1; ; attempt++) {
      await press(desk, base)
      try {
        await shown(desk, `[aria-label^="Choose ${base} "]`, 3000)
        break
      } catch (error) {
        if (attempt === 3) throw error
      }
    }
    // A numbered player's choice ends in his number: `… Player 6 #6`.
    const label = `Choose ${base} ${player}`
    await desk.scorer.press(
      `${labelled(label)}:not([aria-disabled="true"]), [aria-label^=${JSON.stringify(`${label} #`)}]:not([aria-disabled="true"])`,
      label
    )
  }
  await press(desk, 'Apply Override')
}

/** A Mason key, by its name there (`escape`, `enter`, `tab`). */
export async function key(desk: Desk, name: string): Promise<void> {
  await desk.m.pressKey({ key: name })
}

/** Presses the pointer at `at` and holds it there, a mouse or a finger. */
export async function hold(
  desk: Desk,
  at: Point,
  pointerType: 'mouse' | 'touch' = 'mouse'
): Promise<void> {
  await desk.m.pointerDown({
    x: Math.round(at[0]),
    y: Math.round(at[1]),
    ...(pointerType === 'touch' ? { pointerType } : {})
  })
}

/** Moves the held (or hovering) pointer to `at`, in `steps` moves. */
export async function moveTo(desk: Desk, at: Point, steps = 1): Promise<void> {
  await desk.m.pointerMove({
    x: Math.round(at[0]),
    y: Math.round(at[1]),
    steps
  })
}

/** Lets the held pointer go where it is. */
export async function release(desk: Desk): Promise<void> {
  await desk.m.pointerUp({})
}

/** One press, move and release from `from` to `to`, as a finger drags. */
export async function stroke(
  desk: Desk,
  from: Point,
  to: Point,
  steps = 12
): Promise<void> {
  await hold(desk, from)
  await moveTo(desk, to, steps)
  await release(desk)
}

/**
 * Runs `script` with `target`, the first match of `css`, in the page through
 * Mason: an event only the browser itself raises (a pointer the system
 * cancels), or a press a keyboard or assistive technology sends.
 */
export async function onElement(
  desk: Desk,
  css: string,
  script: string
): Promise<void> {
  await desk.m.evalBrowserScript({
    script: `const target = document.querySelector(${scriptLiteral(css)}); if (target == null) throw new Error(${scriptLiteral(`Nothing matches ${css}`)}); ${script}; return ''`,
    output: 'onElement'
  })
}

/**
 * Reads `read` every `stepMs` for `ms`, and answers whether it held its
 * first answer throughout: a state that must not change while it waits.
 */
export async function holds<T>(
  read: () => Promise<T>,
  ms: number,
  stepMs = 250
): Promise<{ held: boolean; first: T; last: T }> {
  const first = await read()
  const end = Date.now() + ms
  let last = first
  while (Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, stepMs))
    last = await read()
    if (JSON.stringify(last) !== JSON.stringify(first))
      return { held: false, first, last }
  }
  return { held: true, first, last }
}

/** Saves a picture of the browser as `<name>.png` in the run directory. */
export async function shot(desk: Desk, name: string): Promise<void> {
  await desk.m.takeScreenshot({ path: desk.ctx.artifact(`${name}.png`) })
}

/** States, as a checkpoint on this browser, what `readBack` asserts. */
export async function check(
  desk: Desk,
  id: string,
  readBack: () => Promise<void>
): Promise<void> {
  await desk.ctx.checkpoint(id, { readBack }, desk.m)
}

/** What the scoring page kept of its time in the background, by its clock. */
export interface HiddenWatch {
  hiddenAt: number | null
  shownAt: number | null
  /** The watched attribute, read as the page hid and every 250 ms or so. */
  readings: Array<string | null>
  now: number
}

/**
 * Has the scoring page itself keep `name` of `css` while it is hidden: until
 * `toFront`, Mason reads the tab in front of it.
 */
export async function watchHidden(
  desk: Desk,
  css: string,
  name: string
): Promise<void> {
  await desk.page.evaluate(`(() => {
    const watch = { hiddenAt: null, shownAt: null, readings: [] }
    window.qaHiddenWatch = watch
    const read = () => {
      const node = document.querySelector(${JSON.stringify(css)})
      watch.readings.push(node == null ? null : node.getAttribute(${JSON.stringify(name)}))
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && watch.hiddenAt == null) {
        watch.hiddenAt = Date.now()
        read()
      } else if (!document.hidden && watch.hiddenAt != null && watch.shownAt == null) {
        watch.shownAt = Date.now()
      }
    })
    setInterval(() => {
      if (document.hidden && watch.hiddenAt != null) read()
    }, 250)
  })()`)
}

/** What `watchHidden` has kept, read once the scoring tab is in front. */
export async function hiddenWatch(desk: Desk): Promise<HiddenWatch> {
  return (await desk.page.evaluate(
    'Object.assign({ now: Date.now() }, window.qaHiddenWatch)'
  )) as HiddenWatch
}

/**
 * Sends the scoring tab to the background: Mason opens a tab of its
 * own in front of it, on the stack's pages stand-in, and reads that one
 * until `toFront`. What the scoring page does meanwhile, `watchHidden` keeps.
 */
export async function toBackground(desk: Desk): Promise<void> {
  const page = desk.ctx.stack.pagesOrigin
  await desk.m.openTab({
    url: page == null ? 'about:blank' : `${page}/background`,
    tabLabel: 'background'
  })
}

/** Closes the tab in front of the scoring tab, and brings the scoring tab back. */
export async function toFront(desk: Desk): Promise<void> {
  await desk.m.closeTab()
  await desk.m.switchTab({ url: desk.scorePath })
}

/**
 * Where the field's run preview draws: its destination marker and whether
 * the line to it shows, read from the scene the probe keeps.
 */
export const MOVE_PREVIEW = `(() => {
  const find = fiber => {
    for (let at = fiber; at != null; at = at.sibling) {
      const value = at.memoizedProps == null ? undefined : at.memoizedProps.value
      const state = value == null || value.getState == null ? undefined : value.getState()
      if (state != null && state.scene != null) return state
      const inner = find(at.child)
      if (inner != null) return inner
    }
    return undefined
  }
  let three
  for (const root of window.qaRoots || []) three = three || find(root.current)
  const guide = three == null ? undefined : three.scene.getObjectByName('move-preview')
  if (guide == null) return null
  const marker = guide.getObjectByName('destination-marker')
  const line = guide.getObjectByName('runner-transition-line')
  return { x: marker.position.x, z: marker.position.z, line: line.visible }
})()`

export async function movePreview(
  desk: Desk
): Promise<{ x: number; z: number; line: boolean }> {
  const preview = (await desk.page.evaluate(MOVE_PREVIEW)) as {
    x: number
    z: number
    line: boolean
  } | null
  if (preview == null) throw new Error('The field draws no move preview')
  return preview
}
