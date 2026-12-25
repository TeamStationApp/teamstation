import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'

import { faultControl, requireDropletHandle } from '../core/dropletStack'
import type { FixtureAccount } from '../core/fixtures'
import type { MaestroDevice } from '../core/maestro'
import { BlockedError } from '../core/result'
import type { E2eContext } from '../core/spec'
import { browserAppOf, signInOnPhone } from './mobileWeb'
import { FixtureEmailRateLimit, scoringFixtureLink } from './scoringFixtureLink'
import { safeStroke } from './swipeSafety'

/** Use the fixture's real, one-use sign-in email. Check the cookie on the phone. */
export async function signInViewportScorer(
  ctx: E2eContext,
  phone: MaestroDevice,
  account: FixtureAccount
): Promise<void> {
  if (ctx.stack.attached == null)
    throw new Error('An isolated stack is required')
  const { faults } = requireDropletHandle(ctx.stack.attached)
  if (faults == null)
    throw new Error('The stack needs the fixture request observer')
  const control = faultControl(faults)
  const origin = ctx.stack.origin
  await requireStagedProbe(origin)
  const verify = async (action: 'reset' | 'verify'): Promise<void> => {
    const run = randomUUID()
    const url = new URL('/viewportProbe/session.html', origin)
    // Safari can reuse a tab when only its fragment changes. Load a new document.
    url.searchParams.set('visit', run)
    url.hash = new URLSearchParams({
      action,
      run,
      actor: account.userId
    }).toString()
    await phone.openLink({ link: url.href, browser: true })
    const prefix = '/api/v1/viewport-session/' + run + '/'
    for (const until = Date.now() + 16000; Date.now() < until;) {
      const reply = (await control.call(
        'GET',
        'requests?path=' + encodeURIComponent(prefix)
      )) as {
        requests: Array<{ path: string }>
      }
      const last = reply.requests.at(-1)?.path
      if (last === prefix + 'ok') return
      if (last != null)
        throw new Error('Phone has an unexpected session after ' + action)
      await pause(400)
    }
    throw new Error('No browser session observation after ' + action)
  }
  await verify('reset')
  let link: string
  try {
    link = await scoringFixtureLink(ctx, account.email, 'web')
  } catch (error) {
    if (!(error instanceof FixtureEmailRateLimit)) throw error
    await signInOnPhone(
      phone,
      account,
      origin,
      browserAppOf(ctx.surface).platform === 'ios'
    )
    await verify('verify')
    return
  }
  try {
    await phone.openLink({
      link: origin + '/' + link.replace(/^signin\//, 'signin-browser/'),
      browser: true
    })
  } catch {
    throw new Error('The phone could not open the fixture sign-in link')
  }
  // Wait for the signed-in page before navigating away from the one-use link.
  // Some mobile browsers omit the page text. The session check still verifies
  // the exact fixture account in either case.
  await phone
    .assertVisible({
      text: 'Your Home|TeamStation menu|Account, ',
      timeout: 18000
    })
    .catch(() => undefined)
  await verify('verify')
}

interface BrowserNode {
  id?: string
  text?: string
  type?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: BrowserNode[]
}

function descendants(root: BrowserNode | BrowserNode[]): BrowserNode[] {
  if (Array.isArray(root)) return root.flatMap(descendants)
  return [root, ...(root.children ?? []).flatMap(descendants)]
}

type Box = NonNullable<BrowserNode['bounds']>

const sized = (box: Box | undefined): box is Box =>
  (box?.height ?? 0) > 0 && (box?.width ?? 0) > 0

/**
 * The first sized node that matches, with the top and foot of the part of
 * the screen it can show in. A menu lists the items below its fold too, at
 * places outside its frame, where a tap closes it: an item of a list shows
 * only inside all that holds the list.
 */
function findControl(
  root: BrowserNode | BrowserNode[],
  matches: (node: BrowserNode) => boolean
): { bounds: Box; top: number; foot: number } | undefined {
  const find = (
    node: BrowserNode,
    held: Box[],
    frames: Box[]
  ): { bounds: Box; top: number; foot: number } | undefined => {
    const { bounds } = node
    if (sized(bounds) && matches(node))
      return {
        bounds,
        top: Math.max(...frames.map(frame => frame.y)),
        foot: Math.min(...frames.map(frame => frame.y + frame.height))
      }
    const holds = sized(bounds) ? [...held, bounds] : held
    const shows =
      node.type === 'CollectionView'
        ? holds
        : node.type === 'Application' && sized(bounds)
          ? [bounds]
          : frames
    for (const child of node.children ?? []) {
      const found = find(child, holds, shows)
      if (found != null) return found
    }
    return undefined
  }
  for (const node of [root].flat()) {
    const found = find(node, [], [])
    if (found != null) return found
  }
  return undefined
}

async function tapBrowserControl(
  phone: MaestroDevice,
  matches: (node: BrowserNode) => boolean
): Promise<boolean> {
  const found = findControl(
    (await phone.hierarchy()) as BrowserNode | BrowserNode[],
    matches
  )
  if (found == null) return false
  const { bounds, top, foot } = found
  const middle = bounds.y + bounds.height / 2
  if (middle < top || middle >= foot) return false
  await phone.tapOn({
    point: Math.round(bounds.x + bounds.width / 2) + ',' + Math.round(middle)
  })
  return true
}

export async function tapViewportBall(
  phone: MaestroDevice,
  ios: boolean
): Promise<void> {
  if (ios) {
    // The pitch history can contain a second text node named Ball.
    // The scoring control has the button role in Safari's hierarchy.
    const hit = await tapBrowserControl(
      phone,
      node =>
        node.type === 'Button' && (node.text === 'Ball' || node.id === 'Ball')
    )
    if (hit) return
  }
  await phone.tapOn({ text: '^Ball$', timeout: 5000 })
}

/** Whether Safari shows its folded bar: the site's name with no button beside it. */
async function safariFolded(phone: MaestroDevice): Promise<boolean> {
  const ids = descendants(
    (await phone.hierarchy()) as BrowserNode | BrowserNode[]
  ).map(node => node.id)
  return ids.includes('TabBarItemTitle') && !ids.includes('ReloadButton')
}

/** How long a page may go on reporting its old height after a swipe folds the bar. */
const FOLD_MS = 3000

/**
 * Sees Safari's toolbar folded after a swipe up. A page that scrolls folds
 * it, and hears of its new height only once the scroll has settled. A fixed
 * scoring page does not scroll: there Safari's own menu hides the bar. The
 * caller's next reading checks the height.
 */
export async function foldSafariToolbar(
  phone: MaestroDevice,
  read: () => Promise<{ bottom: number }>,
  expandedBottom: number
): Promise<void> {
  const until = Date.now() + FOLD_MS
  do {
    if ((await read()).bottom > expandedBottom + 8) return
  } while (Date.now() < until)
  await hideSafariToolbar(phone)
}

const isPageMenu = (node: BrowserNode): boolean =>
  node.text === 'Page Menu' || node.id === 'PageFormatMenuButton'

/** Whether Safari shows its toolbar: the bar with the Page Menu button, which a hidden one lacks. */
export async function safariToolbarShown(
  phone: Pick<MaestroDevice, 'hierarchy'>
): Promise<boolean> {
  return descendants(
    (await phone.hierarchy()) as BrowserNode | BrowserNode[]
  ).some(node => sized(node.bounds) && isPageMenu(node))
}

/** iOS 26 puts Hide Toolbar inside the page menu’s More button. On iOS 27
 * it is visible in the first menu. Its ID and location also change by layout. */
export async function hideSafariToolbar(phone: MaestroDevice): Promise<void> {
  const menu = await tapBrowserControl(phone, isPageMenu)
  if (!menu) {
    if (await safariFolded(phone)) return
    throw new Error('Safari did not show its Page Menu button')
  }
  await pause(600)
  const hide = (node: BrowserNode): boolean =>
    node.id === 'HideToolbar' || /^Hide Toolbars?$/.test(node.text ?? '')
  if (await tapBrowserControl(phone, hide)) return
  if (await tapBrowserControl(phone, node => node.id === 'MoreMenuItem')) {
    await pause(600)
    if (await tapBrowserControl(phone, hide)) return
  }
  // The landscape popover initially shows only its first few actions.
  // Scroll inside the actual menu, leaving the scoring page stationary.
  const nodes = descendants((await phone.hierarchy()) as BrowserNode)
  const screen = nodes.find(node => node.type === 'Application')?.bounds
  const item = nodes.find(node => node.id === 'FindOnPage')?.bounds
  if (screen != null && item != null) {
    const x = Math.round(item.x + item.width / 2)
    // Both ends off the edges, where a system gesture would take the swipe.
    const [start, end] = safeStroke(
      Math.round(screen.y + screen.height * 0.82),
      Math.round(Math.max(item.y, screen.y + screen.height * 0.23)),
      screen
    )
    const point = (y: number): string =>
      (((x - screen.x) / screen.width) * 100).toFixed(1) +
      '%,' +
      (((y - screen.y) / screen.height) * 100).toFixed(1) +
      '%'
    if (start > end)
      for (let attempt = 0; attempt < 3; attempt++) {
        await phone.swipe({
          start: point(start),
          end: point(end),
          duration: 430
        })
        await pause(400)
        if (await tapBrowserControl(phone, hide)) return
      }
  }
  throw new Error('Safari did not show the Hide Toolbar action')
}

/** A collapsed location bar is a small address pill at the top in landscape
 * and the Top layout, or at the foot of a portrait Bottom/Compact page. */
export async function reopenSafariToolbar(
  phone: MaestroDevice,
  portrait: boolean,
  layout: string | undefined
): Promise<void> {
  // The landscape address bar remains an accessibility button even when
  // minimized. Pressing the button restores the full native toolbar.
  if (!portrait) {
    const nodes = descendants((await phone.hierarchy()) as BrowserNode)
    if (nodes.some(node => node.id === 'Address Bar')) {
      await phone.tapOn({ id: '^Address Bar$', timeout: 3500 })
      return
    }
  }
  const pressed = await tapBrowserControl(
    phone,
    node =>
      node.id === 'TabBarItemTitle' ||
      node.id === 'MinimizedLocationBar' ||
      node.id === 'CollapsedLocationBar'
  )
  if (pressed) return
  await phone.tapOn({
    point: !portrait ? '50%,2%' : layout === 'top' ? '50%,9%' : '50%,98%'
  })
}

/** Where the phone draws the scoring menu's button, the page's first control. */
function scoringMenuBox(nodes: BrowserNode[]): Box | undefined {
  return nodes.find(
    node =>
      (node.id === 'Open scoring menu' || node.text === 'Open scoring menu') &&
      (node.bounds?.height ?? 0) > 0
  )?.bounds
}

/**
 * Where the phone draws the scoring menu's button (`y`), and where a page
 * that is in its place has it (`expected`), in the phone's own points. The
 * page can report a scroll of 0 and still be drawn too high, so its reading
 * alone is no proof. `expected` holds where the visible page ends at the
 * foot of the screen, as it does while Safari's toolbar is hidden.
 */
export async function drawnMenu(
  phone: Pick<MaestroDevice, 'hierarchy'>,
  reading: { top: number; bottom: number; menu?: { top: number } }
): Promise<{ y: number; expected: number }> {
  const nodes = descendants(
    (await phone.hierarchy()) as BrowserNode | BrowserNode[]
  )
  const screen = nodes.find(node => node.type === 'Application')?.bounds
  const menu = scoringMenuBox(nodes)
  if (screen == null || menu == null || reading.menu == null)
    throw new Error('Cannot place the scoring menu’s button on the screen')
  return {
    y: menu.y,
    expected: screen.height - (reading.bottom - reading.top) + reading.menu.top
  }
}

/** Number of eligible screenshot rows below the actual web content. In
 * landscape Safari puts the toolbar above the page and the field can fill
 * the screenshot all the way to its foot. */
export async function nativeFooterRows(
  phone: Pick<MaestroDevice, 'hierarchy'>,
  png: { width: number; height: number },
  viewport: {
    width: number
    top: number
    bottom: number
    menu?: { top: number; height: number }
  }
): Promise<number> {
  const nodes = descendants((await phone.hierarchy()) as BrowserNode)
  const menu = scoringMenuBox(nodes)
  const app = nodes.find(node => {
    const b = node.bounds
    return (
      b?.x === 0 &&
      b.y === 0 &&
      b.width > 0 &&
      Math.abs(b.height / b.width - png.height / png.width) < 0.025
    )
  })?.bounds
  if (app == null || menu == null || viewport.menu == null)
    throw new Error(
      'Cannot calibrate the scoring menu against the native screenshot'
    )
  const screenScale = png.width / app.width
  const pageScale = png.width / viewport.width
  const webTop =
    (menu.y + menu.height / 2) * screenScale -
    (viewport.menu.top + viewport.menu.height / 2 - viewport.top) * pageScale
  const webBottom = webTop + (viewport.bottom - viewport.top) * pageScale
  return Math.max(0, Math.min(100, Math.floor(png.height - webBottom)))
}

/**
 * The probe pages are in the web build of a stack brought up with the
 * `viewport-probe` service. On any other stack, `/viewportProbe/*.html` is
 * the app's own index.html (the single-page fallback), and a phone opening it
 * only lands on the app.
 * Checked from this machine before a phone is asked to open one.
 */
export async function requireStagedProbe(origin: string): Promise<void> {
  const missing: string[] = []
  for (const [page, marker] of [
    ['session.html', 'session.js'],
    ['scoring.html', '/viewportProbe/surface.js']
  ]) {
    const res = await fetch(new URL('/viewportProbe/' + page, origin), {
      cache: 'no-store'
    })
    const text = res.ok ? await res.text() : ''
    if (!text.includes(marker)) missing.push(page)
  }
  if (missing.length > 0)
    throw new BlockedError(
      `The viewport probe is not staged on ${origin} (${missing.join(', ')} served as the app). ` +
        'Bring the stack up with --services viewport-probe'
    )
}

/** A level run this long is a background, not the edge of a control. */
const BACKGROUND_ROWS = 20

/**
 * The background at the foot of a screenshot, in four columns clear of the
 * home indicator: the lowest level run of its bottom `rows`. The browser's
 * controls lie above it, and iOS 27 floats them, so a column can cross the
 * rounded end of a control that is as tall as the background below it.
 */
export function footColours(
  png: { width: number; height: number; data: Uint8Array },
  rows: number
): number[][] {
  if (rows === 0) return []
  return [0.12, 0.3, 0.7, 0.88].map(fraction => {
    let longest = 0
    let result: number[] = []
    let anchor: number[] = []
    let length = 0
    for (let y = png.height - 1; y >= Math.max(0, png.height - rows); y--) {
      const i = 4 * (png.width * y + Math.floor(fraction * png.width))
      const rgb = Array.from(png.data.subarray(i, i + 3))
      if (!rgb.every((v, j) => Math.abs(v - anchor[j]) <= 5)) {
        anchor = rgb
        length = 0
      }
      if (++length > longest) {
        longest = length
        result = anchor
      }
      if (length === BACKGROUND_ROWS) return anchor
    }
    return result
  })
}

/**
 * The height, in the screenshot's pixels, of the page below the scorer: the
 * field's own grass, which shows while the browser's toolbar is hidden.
 */
export function grassRows(
  png: { width: number },
  reading: { width: number; bottom: number; root?: { bottom: number } }
): number {
  if (reading.root == null) throw new Error('The reading has no scorer')
  const below = reading.bottom - reading.root.bottom
  return Math.max(0, Math.floor((below * png.width) / reading.width))
}

/** The share of a column's rows that must have the foot's colour: a phone draws its "◀ Settings" link in the band. */
const BAND_SHARE = 0.8

/**
 * Whether the band above the page, the screenshot's top `height` rows, has
 * the colours of the page's `foot` (`footColours` of the same picture). Two
 * columns at the screen's edges, clear of the clock, the battery and the
 * address pill.
 */
export function bandMatchesFoot(
  png: { width: number; height: number; data: Uint8Array },
  height: number,
  foot: number[][]
): boolean {
  const rows = Math.min(png.height, Math.floor(height))
  if (rows < 1) throw new Error('There is no band above the page to compare')
  if (foot.length === 0) throw new Error('There is no foot to compare with')
  return [0.02, 0.98].every(fraction => {
    const x = Math.floor(fraction * png.width)
    let matching = 0
    for (let y = 0; y < rows; y++) {
      const i = 4 * (png.width * y + x)
      const rgb = png.data.subarray(i, i + 3)
      if (
        foot.some(colour =>
          colour.every((value, j) => Math.abs(value - rgb[j]) <= 16)
        )
      )
        matching++
    }
    return matching >= rows * BAND_SHARE
  })
}
