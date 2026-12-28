import { tapSignOut } from '../../core/accountSession'
import { launchAppFresh } from '../../core/cloudPhone'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import { keyboardOnScreen } from '../../core/keyboard'
import { readJson } from '../../core/readback'
import { BlockedError } from '../../core/result'
import type { HarnessContext, Surface, WebSession } from '../../core/spec'
import {
  type FocusNode,
  focusOf,
  noteLostTap,
  readTextField,
  readTextFields,
  typeKeys
} from '../../core/typeInto'
import { appLink } from '../app/pointAtStack'
import { fieldRef } from '../appFieldIds'
import { clearSignInLimits, serverKeptOnHubPhone } from '../coach/coachApp'
import { emptyPitcherTarget } from '../emptyPitcherTarget'
import { openInSafari, type SafariTiming } from '../mobileWeb'
import { ADDRESS_BAR_MASK } from '../platform/browserToolbarLayout'
import { withReader } from '../readerSession'
import { safeSwipe } from '../swipeSafety'

/**
 * The scoring screen's sheets as a scorekeeper drives them, on the surface
 * the run was handed: the develop app on a phone, Safari on an iPhone, or
 * the web in the runner's browser. Every step is a maestro-d command on that
 * device; a control is found by what it reads in the device's hierarchy and
 * pressed where it is drawn.
 */

export interface Node {
  text?: string
  accessibilityText?: string
  id?: string
  type?: string
  enabled?: boolean
  /** Where the tree reports focus (Android's does; iOS's and the web's do not). */
  focused?: boolean
  bounds?: { x: number; y: number; width: number; height: number }
  children?: Node[]
}

/** Labels Safari draws itself, which a phone browser's page never has: its keyboard toolbar's. */
const SAFARI_OWN = new Set(['Done'])
/** Labels Safari's toolbar draws that a page may have too: never matched outside the page. */
const SAFARI_TOOLBAR = new Set([
  'Back',
  'Forward',
  'Share',
  'Tabs',
  'All Tabs',
  'Bookmarks'
])
/** The ids of a phone browser's address field, the way Mason masks it. */
const ADDRESS_FIELD = ADDRESS_BAR_MASK.map(
  mask => new RegExp(`^(?:${String(mask.id)})$`)
)

export const flat = (node: Node): Node[] => [
  node,
  ...(node.children ?? []).flatMap(flat)
]

/** What a node reads: its text, or on the web its accessible name. */
export function textOf(node: Node): string | undefined {
  return node.text ?? node.accessibilityText
}

/**
 * What the page shows, as text, read and never acted on: its text, then
 * each element's accessible name (an icon button's only name), a line each.
 */
export const PAGE_TEXT = `[document.body.innerText, ...[...document.querySelectorAll('[aria-label]')].map(node => node.getAttribute('aria-label'))].join('\\n')`

export async function pageText(web: WebSession): Promise<string> {
  return String(await web.page.evaluate(PAGE_TEXT))
}

/** `text` as a pattern that matches it literally. */
export function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const SAFARI_TIMING: SafariTiming = {}

/**
 * How long a step waits between looks, for a control to be drawn, for the
 * account page to answer a Sign out, and for a typed field to settle.
 */
export const timing = {
  step: 500,
  draw: 15000,
  signOut: 20000,
  /** For a pressed field to take focus while another reports it. */
  focus: 2000,
  /** With no node reporting focus (iOS, the web), for the tree to report any. */
  anyFocus: 500,
  /** For a typed field's value to read back as typed. */
  readBack: 1500,
  /** For a pressed field to stop moving while the keyboard lifts its sheet. */
  still: 2000,
  /** For Safari to start and open an address; `openInSafari`'s own by default. */
  safari: SAFARI_TIMING
}

export const pause = async (ms = timing.step): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The device role every scorer spec names. */
export const SCORER_ROLE = 'phone'

/** The app kind a phone surface launches. */
export function appKindOf(surface: Surface): string {
  return surface === 'android-app' ? 'teamstation-android' : 'teamstation-ios'
}

/** A phone's window in points, for the runner's browser. */
export const PHONE_SIZE = { width: 430, height: 932 }

/** How far from the screen's top and foot a control must be, and where to swipe. */
export interface Clearance {
  top?: number
  /**
   * In a browser, how far above the window's foot a control must end. Leave
   * it unset: a control is then held 6 above Safari's own bottom toolbar (or
   * its address field, when that sits above it) wherever Safari draws it,
   * and only where neither shows does it fall back to 100 for Done and 110
   * for anything else. A given `foot` replaces that measurement. The app
   * draws no bar there, so on a phone a control may reach the window's foot.
   */
  foot?: number
  /**
   * The button of a scoring sheet's pinned footer (Overrides' Apply
   * Override), when the control sits on a sheet that has one: it must end
   * above that footer, which is drawn over the foot of the sheet's content.
   */
  above?: string
  /** The swipe's x, as a share of the window's width (0 to 1). */
  x?: number
}

export interface Scorer {
  m: any
  surface: Surface
  /** The app on a phone, not a browser. */
  native: boolean
  /** The runner's browser session, on web-chromium. */
  web: WebSession | undefined
  /** What is on screen: in a phone browser, only the page's own nodes. */
  nodes: () => Promise<Node[]>
  /** The last node `label` names: its text, its id, or a row it heads. */
  find: (label: string) => Promise<Node | undefined>
  /** Opens a page of the app (`games/<id>/score`). */
  open: (path: string) => Promise<void>
  /** Waits until a node's text, or the screen's text, matches `pattern`. */
  shown: (pattern: string, timeout?: number) => Promise<void>
  /** Waits until nothing `label` names is on screen. */
  gone: (label: string, timeout?: number) => Promise<void>
  /** Presses the control `label` names where it is drawn. */
  tap: (label: string) => Promise<void>
  /** Presses the last control whose text starts with `prefix`. */
  tapStarts: (prefix: string) => Promise<string>
  /** Presses a point of the screen. */
  point: (x: number, y: number) => Promise<void>
  /** Scrolls until `label` is clear of the bars at the screen's top and foot. */
  reach: (label: string, clear?: Clearance) => Promise<void>
  /** Replaces what the text field `label` holds with `value`. */
  input: (label: string, value: string) => Promise<void>
  /** Puts the keyboard away as a person finishing a form does. */
  finishKeyboard: () => Promise<void>
  /** The scoring menu's item `label`. */
  menu: (label: string) => Promise<void>
  /** Keeps the screen as `<surface>-<name>.png` in the run directory. */
  capture: (name: string) => Promise<void>
  /** Every text on screen. */
  texts: () => Promise<string[]>
}

/**
 * The screen's own window, in the hierarchy's units: the `Window` node, or,
 * in a tree with none (Android's), the largest bounded node. Android lists
 * its windows in no fixed order, and the first may be the status bar
 * (1080×132), which would put every control below it off the window. The
 * runner's browser draws no bounds at all: there it is undefined.
 */
export function windowOf(nodes: Node[]): Node['bounds'] {
  const named = nodes.find(node => node.type === 'Window')?.bounds
  if (named != null) return named
  let window: Node['bounds']
  for (const node of nodes) {
    const b = node.bounds
    if (b == null) continue
    if (window == null || b.width * b.height > window.width * window.height) {
      window = b
    }
  }
  return window
}

/** The roster sheet's tabs, each also the heading of a column below them. */
export const SEGMENTS = ['Roster', 'Lineup', 'Defense']

/** The kinds of node a person presses, ahead of a label that reads the same. */
const PRESSABLE = /^(Button|Switch|TextField)$/

/**
 * The node `label` names: its text, its id, or a row it heads (`label, …`);
 * an Undo button is named by the start of what it reads. Where several read
 * the same, a roster tab is the first that is not plain text (the column it
 * heads repeats its name below it); anything else is the last button, switch
 * or text field, else the last node.
 */
export function named(nodes: Node[], label: string): Node | undefined {
  const undo = label.startsWith('Undo ')
  const matches = nodes.filter(node => {
    const text = textOf(node)
    return (
      node.bounds != null &&
      // Safari's own toolbar has a More button of its own.
      node.id !== 'MoreMenuButton' &&
      (text === label ||
        node.id === label ||
        text?.startsWith(label + ',') === true ||
        (undo && text?.startsWith(label) === true))
    )
  })
  const segment = SEGMENTS.includes(label)
    ? matches.find(node => node.type != null && node.type !== 'StaticText')
    : undefined
  return (
    segment ??
    matches.filter(node => PRESSABLE.test(node.type ?? '')).at(-1) ??
    matches.at(-1)
  )
}

/** The roster sheet's footer, drawn over the foot of the list it saves. */
export const ROSTER_FOOTER = 'Save Rosters'

/**
 * The foot a phone browser's control must clear once Safari 27 has collapsed
 * its bottom toolbar out of the tree while the page scrolled: the slim bar it
 * leaves and the home indicator under it.
 */
export const SAFARI_COLLAPSED_FOOT = 60

/** A field only the player form has: open, it covers the roster footer. */
const PLAYER_FORM = 'First Name'

/** Whether `outer` holds the whole of `inner`. */
const holds = (
  outer: NonNullable<Node['bounds']>,
  inner: NonNullable<Node['bounds']>
): boolean =>
  outer.x <= inner.x &&
  outer.y <= inner.y &&
  outer.x + outer.width >= inner.x + inner.width &&
  outer.y + outer.height >= inner.y + inner.height

/**
 * The top of what Safari draws along the bottom of the screen: its own Back,
 * Share, Tabs… buttons, its address field when that sits above them, and the
 * panel that holds them, outside the page, in the window's lower half.
 * Undefined where the buttons do not show. The panel is measured, not just
 * the controls in it: with the address field above the toolbar (Tabs set to
 * Bottom) Safari's panel starts about 46 above the field, and it takes a tap
 * there.
 * Safari 26 and 27 draw it at different heights (27 can move the address bar
 * to the top and leave a toolbar of its own at the foot, or keep the address
 * field above that toolbar), so a fixed allowance either hides a control
 * above it or calls one covered that is clear of it.
 */
export function safariChromeTop(
  all: Node[],
  page: Node[],
  window: NonNullable<Node['bounds']>
): number | undefined {
  const inPage = new Set(page)
  const middle = window.y + window.height / 2
  const low = all.filter(
    node => !inPage.has(node) && node.bounds != null && node.bounds.y > middle
  )
  const toolbar = low.filter(node => SAFARI_TOOLBAR.has(textOf(node) ?? ''))
  // The address field counts only beside the toolbar's row: alone it is the
  // pill Safari leaves when it collapses its bars, which reach measures as
  // the collapsed bar instead.
  if (toolbar.length === 0) return undefined
  const field = low.filter(node =>
    ADDRESS_FIELD.some(id => id.test(node.id ?? ''))
  )
  const panel = low.filter(node =>
    toolbar.some(button => holds(node.bounds!, button.bounds!))
  )
  return Math.min(
    ...[...toolbar, ...field, ...panel].map(node => node.bounds!.y)
  )
}

/**
 * The lowest a control `label` may reach on screen and still be pressed.
 * While the roster sheet is open (its footer on screen, no player form over
 * it), 6 above the footer, on every surface. Otherwise, in the app, the
 * window's foot, where a sheet's own bottom button sits (Settings' Done); in
 * a browser, `foot` above it when given, else 6 above Safari's own bottom
 * toolbar (`chrome`) when it shows, else a fixed allowance for it.
 */
export function clearFoot(
  nodes: Node[],
  window: NonNullable<Node['bounds']>,
  label: string,
  native: boolean,
  foot?: number,
  chrome?: number
): number {
  const footer =
    label === ROSTER_FOOTER ? undefined : named(nodes, ROSTER_FOOTER)?.bounds
  const form = nodes.some(node => textOf(node) === PLAYER_FORM)
  if (footer != null && !form) return footer.y - 6
  const bottom = window.y + window.height
  if (native) return bottom
  if (foot == null && chrome != null) return chrome - 6
  return bottom - (foot ?? (label === 'Done' ? 100 : 110))
}

/** A sheet footer's padding above its own button (ScoringSheet's footer). */
const FOOTER_PADDING = 12

/**
 * `limit`, held 6 above the pinned footer whose button is `above` when that
 * button is on the page: the footer starts its padding above the button, and
 * a control under it presses the footer instead.
 */
export function abovePinned(
  page: Node[],
  limit: number,
  above?: string
): number {
  const button = above == null ? undefined : named(page, above)?.bounds
  return button == null ? limit : Math.min(limit, button.y - FOOTER_PADDING - 6)
}

/** Whether the middle of `bounds`, where a tap presses, lies outside `window`. */
export function offWindow(
  bounds: NonNullable<Node['bounds']>,
  window: NonNullable<Node['bounds']>
): boolean {
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  return (
    x < window.x ||
    x > window.x + window.width ||
    y < window.y ||
    y > window.y + window.height
  )
}

/** The roster sheet's Roster list, which ends where the footer begins. */
export const ROSTER_LIST = 'Edit roster players'

/**
 * Whether `node` is a row of the roster sheet's list whose middle, where a
 * tap presses, is scrolled out of the list. The tree still gives such a row
 * its whole box, and a tap there presses what is drawn past the list's edge
 * (the footer's microphone).
 */
export function outOfList(nodes: Node[], node: Node): boolean {
  const list = nodes.find(one => one.id === ROSTER_LIST)
  return (
    list?.bounds != null &&
    list !== node &&
    node.bounds != null &&
    flat(list).includes(node) &&
    offWindow(node.bounds, list.bounds)
  )
}

/** The control Safari draws on the field without naming it to the hierarchy. */
export const EMPTY_PITCHER = 'Assign P'

/**
 * Drives the screen of `m` on `surface`. `origin` is the stack's web build,
 * which a phone browser and the runner's browser open pages on.
 */
export function scorerOn(
  m: any,
  surface: Surface,
  origin: string,
  artifact: (name: string) => string,
  web?: WebSession
): Scorer {
  const native = surface === 'ios-app' || surface === 'android-app'
  const phoneBrowser = surface === 'web-safari-ios'
  /** In a phone browser, only the page's own nodes; elsewhere every node. */
  const pageOf = (all: Node[]): Node[] => {
    if (!phoneBrowser) return all
    const page = all.find(node => node.type === 'WebView')
    return page == null ? all : flat(page)
  }
  const nodes = async (): Promise<Node[]> =>
    pageOf(flat((await m.hierarchy()) as Node))
  const find = async (label: string): Promise<Node | undefined> =>
    named(await nodes(), label)
  /**
   * What a tap presses: the page's node, or in a phone browser one Safari
   * draws itself (the keyboard's Done) when the page has none. Only Safari's
   * own labels go outside the page: Safari's toolbar has a Back of its own,
   * which would leave the page, so a page label missing from one look is
   * looked for again, never taken from Safari.
   */
  const pressable = async (
    label: string
  ): Promise<{
    node: Node | undefined
    window: Node['bounds']
    /** Scrolled out of the list it is a row of. */
    out: boolean
  }> => {
    const all = flat((await m.hierarchy()) as Node)
    const node =
      named(pageOf(all), label) ??
      (phoneBrowser && SAFARI_OWN.has(label) ? named(all, label) : undefined)
    return {
      node,
      window: windowOf(all),
      out: node != null && outOfList(all, node)
    }
  }
  const point = async (x: number, y: number): Promise<void> => {
    await m.tapOn({ point: `${Math.round(x)},${Math.round(y)}` })
    await pause()
  }
  const centre = async (node: Node): Promise<void> => {
    const b = node.bounds!
    await point(b.x + b.width / 2, b.y + b.height / 2)
  }
  /**
   * Whether the empty pitcher's marker is drawn, read from a screenshot:
   * Safari leaves the field's painted nameplates out of its accessibility
   * tree, so in a phone browser its label is never in the hierarchy.
   */
  const emptyPitcherDrawn = async (): Promise<boolean> => {
    const window = windowOf(flat((await m.hierarchy()) as Node))
    if (window == null) return false
    try {
      emptyPitcherTarget(Buffer.from(await m.screenshot()), window.width)
      return true
    } catch {
      return false
    }
  }
  const texts = async (): Promise<string[]> => {
    const found = (await nodes()).flatMap(node => {
      const text = textOf(node)
      return text == null ? [] : [text]
    })
    return phoneBrowser && (await emptyPitcherDrawn())
      ? [...found, EMPTY_PITCHER]
      : found
  }
  const shown = async (pattern: string, timeout = 30000): Promise<void> => {
    const wanted = new RegExp(pattern)
    const until = Date.now() + timeout
    for (;;) {
      const all = await nodes()
      if (
        all.some(
          node => wanted.test(textOf(node) ?? '') || wanted.test(node.id ?? '')
        ) ||
        wanted.test(all.map(node => textOf(node) ?? '').join(' ')) ||
        // In the runner's browser maestro-d's hierarchy leaves out a sheet's
        // text: the page's own text is read instead.
        (web != null && wanted.test(await pageText(web))) ||
        (phoneBrowser &&
          pattern === EMPTY_PITCHER &&
          (await emptyPitcherDrawn()))
      )
        return
      if (Date.now() > until) throw new Error(`Not on screen: ${pattern}`)
      await pause()
    }
  }
  const gone = async (label: string, timeout = 15000): Promise<void> => {
    const until = Date.now() + timeout
    while ((await find(label)) != null) {
      if (Date.now() > until) throw new Error(`Still on screen: ${label}`)
      await pause()
    }
  }
  const tap = async (label: string): Promise<void> => {
    await m.waitForAnimationToEnd({ timeout: 3000 })
    if (phoneBrowser && label === EMPTY_PITCHER) {
      // Safari leaves the field's painted nameplates out of its
      // accessibility tree: the empty pitcher's marker, in a screenshot.
      const window = windowOf(flat((await m.hierarchy()) as Node))
      if (window == null) throw new Error('Safari drew no window to look in')
      const { x, y } = emptyPitcherTarget(
        Buffer.from(await m.screenshot()),
        window.width
      )
      await point(x, y)
      return
    }
    const until = Date.now() + timing.draw
    let look = await pressable(label)
    while (look.node == null && Date.now() < until) {
      await pause()
      look = await pressable(label)
    }
    if (look.node?.bounds == null || look.window == null) {
      // A label Safari's toolbar also draws would match Safari's own there.
      if (look.node == null && phoneBrowser && SAFARI_TOOLBAR.has(label))
        throw new Error(
          `${label} is not on the page after ${timing.draw / 1000} s (Safari's own ${label} is never pressed for it)`
        )
      // Not in the hierarchy by name, or named with no point to press (the
      // runner's browser draws no bounds): maestro-d's own text match.
      await m.tapOn({ text: `^${literal(label)}$`, timeout: 15000 })
      await pause()
      return
    }
    if (look.out || offWindow(look.node.bounds, look.window)) {
      // Drawn past the window's edge, or its list's (a row a list grew by
      // pushed it below the fold): scrolled into view and looked for again,
      // never pressed off screen, where maestro-d refuses the point, nor
      // under the roster's footer, whose microphone would take the tap.
      await reach(label)
      look = await pressable(label)
      if (
        look.node?.bounds == null ||
        look.window == null ||
        look.out ||
        offWindow(look.node.bounds, look.window)
      )
        throw new Error(`${label} is drawn off screen, even once reached`)
    }
    await centre(look.node)
  }
  const tapStarts = async (prefix: string): Promise<string> => {
    await m.waitForAnimationToEnd({ timeout: 3000 })
    const node = (await nodes())
      .filter(
        found =>
          textOf(found)?.startsWith(prefix) === true && found.bounds != null
      )
      .at(-1)
    if (node == null) throw new Error(`Nothing on screen starts ${prefix}`)
    await centre(node)
    return textOf(node)!
  }
  const reach = async (
    label: string,
    { top = 80, foot, above, x = 0.65 }: Clearance = {}
  ): Promise<void> => {
    // Where the control was before the last swipe: a swipe that leaves it
    // there found the page at its end.
    let before: string | undefined
    for (let attempt = 0; attempt < 8; attempt++) {
      const all = flat((await m.hierarchy()) as Node)
      const page = pageOf(all)
      const window = windowOf(all)
      // The runner's browser draws no bounds: nothing to measure or move.
      if (window == null) return
      const target = named(page, label)?.bounds
      const chrome = phoneBrowser
        ? safariChromeTop(all, page, window)
        : undefined
      const limit = abovePinned(
        page,
        clearFoot(page, window, label, native, foot, chrome),
        above
      )
      if (
        target != null &&
        target.height > 0 &&
        target.y >= top &&
        target.y + target.height <= limit
      )
        return
      // In a phone browser with no toolbar in the tree (Safari 27 collapsed
      // it while the page scrolled) and a page at its end, the fixed
      // allowance can hold a control at the form's foot forever: it is clear
      // once it clears the collapsed bar, and the roster footer when shown.
      const where = target == null ? undefined : JSON.stringify(target)
      if (
        phoneBrowser &&
        chrome == null &&
        foot == null &&
        target != null &&
        where === before &&
        target.y >= top &&
        target.y + target.height <=
          abovePinned(
            page,
            clearFoot(page, window, label, native, SAFARI_COLLAPSED_FOOT),
            above
          )
      )
        return
      // With Safari's toolbar in the tree and the page at its end (a sheet
      // that scrolls in its own container leaves Safari's bars up), a
      // control that cannot come wholly clear is pressed where a tap lands:
      // its middle, once that clears the limit.
      if (
        phoneBrowser &&
        chrome != null &&
        foot == null &&
        target != null &&
        where === before &&
        target.y >= top &&
        target.y + target.height / 2 <= limit
      )
        return
      before = where
      // The swipe starts above the limit, so a footer never takes it, and
      // runs back down when the control is above the top. Points in the
      // hierarchy's units: maestro-d reads a `start` string as shares.
      const low = Math.round(
        Math.min(window.y + window.height * 0.75, limit - 45)
      )
      const high = Math.round(window.y + window.height * 0.35)
      const [from, to] =
        target != null && target.y < top ? [high, low] : [low, high]
      const across = Math.round(window.x + window.width * x)
      // Off the edges, where Android's shade and home gesture would take it.
      await m.swipe(
        safeSwipe(
          {
            startX: across,
            startY: from,
            endX: across,
            endY: to,
            duration: 400
          },
          window
        )
      )
      await pause()
    }
    throw new Error(`${label} never came clear on screen`)
  }
  /**
   * Whether `node` is the text field `label` names: by its label, its label
   * used as its id, or the id the app gives the field (`fieldRef`), which
   * names an iOS field in place of its label.
   */
  const fieldNamed = (node: Node, label: string): boolean =>
    (textOf(node) === label ||
      node.id === label ||
      node.id === fieldRef(label).id) &&
    /TextField|EditText|textbox/i.test(node.type ?? 'TextField')
  /** The field `label` where the tree draws it now. */
  const fieldOf = async (label: string): Promise<Node | undefined> =>
    (await nodes()).filter(node => fieldNamed(node, label)).at(-1)
  /**
   * Waits for the field to stop moving, up to `timing.still`: a keyboard
   * that comes up lifts the sheet under it (the Create Player sheet rises
   * about 95 points on iOS 27), and keys typed while it rises are dropped
   * ("Jose" read back "Jse").
   */
  const still = async (label: string): Promise<void> => {
    const where = async (): Promise<string> =>
      JSON.stringify((await fieldOf(label))?.bounds)
    const until = Date.now() + timing.still
    let last = await where()
    while (Date.now() < until) {
      await pause(Math.min(timing.step, 100))
      const now = await where()
      if (now === last) return
      last = now
    }
  }
  /**
   * Presses the field where it is drawn now, waits for it to hold still
   * and, where the tree reports focus, to hold focus: a focus move a Return
   * started can still be under way, and text typed then goes to the field
   * losing focus. A press at where the field was before the keyboard
   * lifted the sheet lands on the field below it.
   */
  const focus = async (label: string): Promise<void> => {
    const holds = (node: FocusNode): boolean => fieldNamed(node, label)
    const focusTiming = {
      focusMs: timing.focus,
      anyFocusMs: timing.anyFocus
    }
    for (let press = 1; press <= 2; press++) {
      const field = await fieldOf(label)
      if (field?.bounds == null) throw new Error(`No field ${label}`)
      await centre(field)
      await still(label)
      const seen = await focusOf(m, holds, focusTiming, phoneBrowser)
      if (seen !== 'elsewhere') return
      if (press === 1 && phoneBrowser) noteLostTap(label)
    }
    throw new Error(`${label} never took focus: another field kept it`)
  }
  /**
   * What the field holds once it reads `value`, or by the deadline; nothing
   * where the surface gives a field no value (Android, the web's tree).
   * Read by the field's id, and by its label where the tree has no id.
   */
  const settled = async (
    label: string,
    value: string
  ): Promise<string | undefined> => {
    const { id } = fieldRef(label)
    const until = Date.now() + timing.readBack
    for (;;) {
      const actual =
        (await readTextField(m, id)) ?? (await readTextField(m, label))
      if (actual == null || actual === value || Date.now() >= until)
        return actual
      await pause(Math.min(timing.step, 100))
    }
  }
  /** Clears the field and types `value`, once it holds focus. */
  const write = async (label: string, value: string): Promise<void> => {
    await focus(label)
    await m.eraseText({ characters: 200 })
    if (value !== '') await m.inputText({ text: value })
  }
  /**
   * Puts back any other field that typing `label` changed from what it held
   * in `before`: text typed while a Return's focus move is under way goes
   * to the field losing focus. `before` keys each field by the name the tree
   * gives it, its id where the app sets one and else its label, so `label`
   * is passed over by either.
   */
  const restoreStrays = async (
    label: string,
    before: Map<string, string> | undefined
  ): Promise<void> => {
    if (before == null) return
    const after = await readTextFields(m)
    const { id } = fieldRef(label)
    for (const [name, held] of before) {
      const now = after?.get(name)
      if (name === label || name === id || now == null || now === held) continue
      if ((await fieldOf(name))?.bounds == null)
        throw new Error(
          `${name} went from ${JSON.stringify(held)} to ${JSON.stringify(now)} while typing ${label}`
        )
      await write(name, held)
    }
  }
  /**
   * Replaces what the field holds with `value`, typed whole, and where the
   * surface reads a field back, checks it. A miss is typed again one key
   * at a time (`typeKeys`, at most SLOW_TYPING_MS): a field can drop the
   * keys of a whole string that arrive while it redraws. Each try presses
   * the field where it is then (`focus`). Text that strayed into another
   * field is put back after each try.
   */
  const input = async (label: string, value: string): Promise<void> => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      await focus(label)
      const before = await readTextFields(m)
      await m.eraseText({ characters: 200 })
      if (value !== '') {
        if (attempt === 1) await m.inputText({ text: value })
        else await typeKeys(m, label, value)
      }
      await restoreStrays(label, before)
      // An empty value is not read back: XCUITest reports a placeholder.
      if (value === '') return
      const actual = await settled(label, value)
      if (actual == null || actual === value) return
      if (attempt === 2)
        throw new Error(
          `${label} holds ${JSON.stringify(actual)} after typing ${JSON.stringify(value)} whole, then one key at a time`
        )
    }
  }
  const keyboardUp = async (): Promise<boolean> =>
    keyboardOnScreen((await m.hierarchy()) as Node)
  const finishKeyboard = async (): Promise<void> => {
    if (native) {
      for (let i = 0; i < 3; i++) {
        if (!(await keyboardUp())) return
        await m.pressKey('Enter')
      }
      return
    }
    // A browser's keyboard has a Done of its own; with no keyboard up there
    // is nothing to finish, and no Done to press.
    if (await keyboardUp()) await tap('Done')
  }
  const open = async (path: string): Promise<void> => {
    const relative = path.replace(/^\/+/, '')
    if (native) {
      await m.openLink({ link: appLink(relative) })
      // iOS asks once before a link opens the app it names.
      if ((await find('Open')) != null) await tap('Open')
    } else {
      await m.openLink({
        link: `${origin}/${relative}`,
        ...(phoneBrowser ? { browser: true } : {})
      })
    }
    await pause(timing.step * 3)
  }
  return {
    m,
    surface,
    native,
    web,
    nodes,
    find,
    open,
    shown,
    gone,
    tap,
    tapStarts,
    point,
    reach,
    input,
    finishKeyboard,
    menu: async label => {
      await tap('Open scoring menu')
      await tap(label)
    },
    capture: async name => {
      await m.waitForAnimationToEnd({ timeout: 3000 })
      await m.takeScreenshot({ path: artifact(`${surface}-${name}.png`) })
    },
    texts
  }
}

/** The heading the account page shows in place of the account when nobody is signed in. */
export const SIGN_IN_HEADING = 'Sign in to TeamStation'

/** What the account page shows: the sign-in heading, the Sign out control, or neither yet. */
type AccountPage = 'signed out' | 'signed in' | undefined

/** What `signedOut` reads the account page by. */
const SIGN_OUT = 'Sign out'

/**
 * Which of the sign-in heading and Sign out the page holds anywhere in the
 * hierarchy, drawn or not: a long account page keeps Sign out below the
 * fold, where `assertVisible` never sees it. A look that fails (a slow
 * page's source read) holds neither.
 */
async function accountTexts(
  m: any
): Promise<{ heading: boolean; signOut: boolean }> {
  try {
    const texts = flat((await m.hierarchy()) as Node).map(textOf)
    return {
      heading: texts.includes(SIGN_IN_HEADING),
      signOut: texts.includes(SIGN_OUT)
    }
  } catch {
    return { heading: false, signOut: false }
  }
}

/**
 * Polls the account page for up to `timing.signOut`. Before a Sign out the
 * first of the heading or the Sign out control answers; after one, Sign out
 * is drawn until the page has gone, so only the heading answers early, and
 * Sign out is what the page still shows once the wait is over. Each look
 * reads the page's hierarchy, then, holding neither, asks maestro-d.
 */
async function accountPage(
  m: any,
  afterSignOut: boolean
): Promise<AccountPage> {
  const seen = async (text: string): Promise<boolean> =>
    await m.assertVisible({ text, timeout: timing.step * 2 }).then(
      () => true,
      () => false
    )
  const until = Date.now() + timing.signOut
  for (;;) {
    const held = await accountTexts(m)
    if (held.heading || (await seen(SIGN_IN_HEADING))) return 'signed out'
    const signOut = held.signOut || (await seen(SIGN_OUT))
    if (signOut && !afterSignOut) return 'signed in'
    if (Date.now() >= until) return signOut ? 'signed in' : undefined
    await pause()
  }
}

/** How long the scroll to the account page's Sign out may take: a long page's every look is slow in Safari. */
const SIGN_OUT_SCROLL_MS = 60000

/**
 * Signs a phone's browser out of an earlier run's session: Safari cannot be
 * cleared from here, and it keeps the last account signed in. The account
 * page shows the sign-in form when nobody is signed in. A page that shows
 * neither the form nor Sign out (`timing.signOut`, 20 s) is opened once
 * more before that fails. After each Sign out the page is watched
 * (`timing.signOut`) until it shows the sign-in heading; a slow sign-out is
 * waited for, never tapped again early.
 *
 * The page is opened in a Safari started afresh, not by a link. After two
 * links one after the other Safari was left, 8 times of 9, with XCUITest
 * reading every element of the page as not displayed: Mason's taps on them
 * did nothing and still answered as done, so the sign-in form never opened
 * (an iPhone 15 on iOS 27, 2026-12-28). Started afresh it was not, 10 of 10.
 */
export async function signedOut(m: any, origin: string): Promise<void> {
  const openPage = async (): Promise<AccountPage> => {
    await openInSafari(m, `${origin}/account`, timing.safari)
    return await accountPage(m, false)
  }
  let page = await openPage()
  page ??= await openPage()
  for (let signOuts = 0; page !== 'signed out'; signOuts++) {
    if (signOuts === 3)
      throw new Error(
        `The account page still shows Sign out ${timing.signOut / 1000} s after each of three Sign outs`
      )
    try {
      // Below the fold on a long account page.
      await m.scrollUntilVisible({
        element: { text: SIGN_OUT },
        direction: 'DOWN',
        timeout: SIGN_OUT_SCROLL_MS
      })
    } catch {
      if (page == null)
        throw new Error(
          `The account page showed neither ${SIGN_IN_HEADING} nor Sign out in ${timing.signOut / 1000} s, opened twice`
        )
    }
    await tapSignOut(m, SIGN_OUT)
    page = await accountPage(m, true)
  }
}

/**
 * The scorer `role` of the scenario's world, signed in through the real
 * password form on the run's surface: the develop app cleared and pointed
 * at the stack, Safari on the phone, or a phone-sized window of the
 * runner's browser.
 */
export async function openScorer(
  ctx: HarnessContext,
  role = 'scorer',
  size = PHONE_SIZE
): Promise<Scorer> {
  const origin = ctx.stack.origin
  await clearSignInLimits(ctx)
  if (ctx.surface === 'web-chromium') {
    const session = withReader(await ctx.browser(size))
    await session.m.openLink({ link: `${origin}/sign-in` })
    await ctx.signIn(role, session.m)
    return scorerOn(session.m, ctx.surface, origin, ctx.artifact, session)
  }
  if (ctx.surface === 'web-safari-ios') {
    const m = await ctx.mobileBrowser(SCORER_ROLE, `${origin}/sign-in`)
    await signedOut(m, origin)
    // Afresh, as the account page (`signedOut`).
    await openInSafari(m, `${origin}/sign-in`, timing.safari)
    await ctx.signIn(role, m)
    return scorerOn(m, ctx.surface, origin, ctx.artifact)
  }
  const appId = ctx.app(appKindOf(ctx.surface))
  const m = ctx.attached(SCORER_ROLE)
  await launchAppFresh(m, { appId })
  // A clear forgets the server: the link points the app back at the stack.
  await serverKeptOnHubPhone(m, appId, origin)
  await ctx.signIn(role, m)
  return scorerOn(m, ctx.surface, origin, ctx.artifact)
}

/** Signs an account in through the API, answering its bearer token. */
export type SignIn = (
  baseUrl: string,
  account: Pick<FixtureAccount, 'email' | 'password'>
) => Promise<string>

async function signInWithApi(
  baseUrl: string,
  account: Pick<FixtureAccount, 'email' | 'password'>
): Promise<string> {
  const { signInTestAccount } =
    await import('../../../src/test/passwordFixtures')
  return await signInTestAccount(baseUrl, account)
}

/** A game's book as the server keeps it: each stored play and the open at-bat. */
export interface Book {
  plays: any[]
  currentPlay: any
}

/**
 * Reads games' books as `account` reads them, through the stack's API: what
 * the screen saved, never what it shows.
 */
export function bookReader(
  ctx: HarnessContext,
  account: Pick<FixtureAccount, 'email' | 'password'>,
  signIn: SignIn = signInWithApi
): (gameId: string) => Promise<Book> {
  let token: string | undefined
  return async gameId => {
    token ??= await signIn(`${ctx.stack.origin}/api/v1`, account)
    const answer = (await readJson(
      ctx.stack.origin,
      `/api/v1/games/${encodeURIComponent(gameId)}/events`,
      { headers: { authorization: `Bearer ${token}` } }
    )) as { plays?: any[]; currentPlay?: any }
    return {
      plays: (answer.plays ?? []).map(play => play?.gumbo ?? play),
      currentPlay: answer.currentPlay ?? null
    }
  }
}

/** Polls `read` until `matches` holds, or fails naming `what`. */
export async function until<T>(
  read: () => Promise<T>,
  matches: (value: T) => boolean,
  what: string,
  timeout = 20000
): Promise<T> {
  const end = Date.now() + timeout
  for (;;) {
    const value = await read()
    if (matches(value)) return value
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await pause(timing.step / 2)
  }
}

/**
 * Holds every API request under `prefix` for `ms` on the stack's fault
 * server (its `delay` stand-in), so a save the screen makes stays unsent;
 * `null` lets the next ones through at once.
 */
export async function holdRequests(
  ctx: HarnessContext,
  prefix: string | null,
  ms = 30000
): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes to hold a save')
  await control.call('PUT', 'delay', prefix == null ? null : { prefix, ms })
}

/** A world id list (`a,b,c`) as its parts. */
export function listOf(ids: Record<string, string>, name: string): string[] {
  const value = ids[name]
  if (value == null) throw new Error(`The world has no ${name}`)
  return value.split(',')
}

/** The world the scoring sheets' scenarios open their games from. */
export const SHEETS_WORLD = 'scoring-sheets'

/** One scenario's scorer, world and the games it has opened. */
export interface Sheets {
  ctx: HarnessContext
  s: Scorer
  world: FixtureManifest
  book: (gameId: string) => Promise<Book>
  /** The game the screen opened last. */
  game: string
  ready: string[]
  noPitcher: string[]
}

export async function begin(ctx: HarnessContext): Promise<Sheets> {
  const world = await ctx.fixture(SHEETS_WORLD)
  const s = await openScorer(ctx)
  return {
    ctx,
    s,
    world,
    book: bookReader(ctx, world.accounts.scorer),
    game: '',
    ready: listOf(world.ids, 'readyGames'),
    noPitcher: listOf(world.ids, 'noPitcherGames')
  }
}

/**
 * Opens a game no scenario has scored, on its first pitch, or, `missing`,
 * one whose home lineup has no pitcher; or `existing` again.
 */
export async function open(
  run: Sheets,
  missing = false,
  existing?: string
): Promise<void> {
  const pool = missing ? run.noPitcher : run.ready
  const game = existing ?? pool.shift()
  if (game == null) throw new Error('The world has no unopened game left')
  run.game = game
  await run.s.open(`games/${game}/score`)
  // The menu button is an icon: in a browser its name is only its
  // aria-label, which maestro-d's hierarchy leaves out, so the page is read.
  if (run.s.web != null)
    await run.s.web.page.waitForSelector('[aria-label="Open scoring menu"]', {
      timeout: 45000
    })
  else await run.s.shown('^Open scoring menu$', 45000)
  if (existing == null) {
    // The pad's buttons draw their names in capitals in a browser; the
    // page's own label is the name.
    if (run.s.web != null && !missing)
      await run.s.web.page.waitForSelector('[aria-label="Ball"]')
    else await run.s.shown(missing ? 'Assign a pitcher' : '^Ball$')
  }
}

/** Waits until the open game's book, as the server keeps it, matches. */
export async function waitForBook(
  run: Sheets,
  matches: (game: Book) => boolean,
  what: string
): Promise<Book> {
  return await until(async () => await run.book(run.game), matches, what)
}
