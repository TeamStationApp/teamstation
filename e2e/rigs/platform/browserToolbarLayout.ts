import { BlockedError } from '../../core/result'
import { hierarchyText } from '../../core/typeInto'
import { pastFirstRun } from '../mobileWeb'
import { safeStroke } from '../swipeSafety'

/**
 * A phone browser's toolbar layout: Safari's Tabs setting (Compact, Bottom,
 * Top) or Chrome's Address bar setting on Android (Top, Bottom).
 */
export type ToolbarLayout = 'compact' | 'bottom' | 'top'

/** The layouts each phone browser offers, in the order a spec runs them. */
export const TOOLBAR_LAYOUTS: Record<'ios' | 'android', ToolbarLayout[]> = {
  ios: ['compact', 'bottom', 'top'],
  android: ['bottom']
}

/**
 * The browser's address field, which shows the stack's address (a different
 * pool stack each run): left out of a golden of a page in a phone browser.
 */
export const ADDRESS_BAR_MASK: Array<Record<string, unknown>> = [
  { id: '.*url_bar' },
  { id: 'TabBarItemTitle' },
  { id: 'URL' }
]

/**
 * The address-bar masks for the screen `m` shows now: only those whose
 * element is drawn, since a mask names an element that must be on screen,
 * and a folded toolbar or the other platform's browser draws none.
 */
export async function addressBarMask(
  m: any
): Promise<Array<Record<string, unknown>>> {
  const ids = nodesOf((await m.hierarchy()) as LayoutNode)
    .map(node => node.id)
    .filter((id): id is string => typeof id === 'string' && id !== '')
  return ADDRESS_BAR_MASK.filter(mask => {
    const whole = new RegExp(`^(?:${String(mask.id)})$`)
    return ids.some(id => whole.test(id))
  })
}

/** Where a node is drawn, in the screen's own units. */
export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/** A view hierarchy node as maestro-d reports it on either platform. */
export interface LayoutNode {
  text?: string
  id?: string
  type?: string
  value?: unknown
  checked?: unknown
  selected?: unknown
  attributes?: Record<string, unknown>
  bounds?: Bounds
  children?: LayoutNode[]
}

/** The clock a wait is measured by: a test passes one of its own. */
export interface Clock {
  now: () => number
  pause: (ms: number) => Promise<void>
}

const REAL_CLOCK: Clock = {
  now: () => Date.now(),
  pause: async ms => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
}

// Each budget is three times the slowest time an iOS 27 iPhone took for the
// step, rounded up to five seconds.
/** Settings' Apps row, on screen and at rest: 26.9 s. */
const APPS_MS = 85_000
/** The Safari row on the Apps page: 35.3 s. */
const SAFARI_MS = 110_000
/** The layout picker on the Safari page: 22.3 s. */
const PICKER_MS = 70_000
/** From a tap on a row to the end of the look that shows its page: 7 s. */
const PAGE_MS = 25_000
/** From a tap on an option to the end of the look that shows it chosen: 5 s. */
const READ_BACK_MS = 15_000

// Chrome's two are not measured: no Android phone has timed them yet.
/** Each wait for Chrome's menu button, for its open menu, and for Settings in it. */
const CHROME_MENU_MS = 10_000
/** Each wait for Chrome's Address bar row, and for its Top and Bottom. */
const ADDRESS_BAR_MS = 15_000

/** Between two looks at a list, or at a setting, that may still be changing. */
const LOOK_AGAIN_MS = 300
/** Slow enough for a drag of half the list not to fling it. */
const DRAG_MS = 800

/** The label each platform's setting shows for a layout. */
function labelOf(platform: 'ios' | 'android', layout: ToolbarLayout): RegExp {
  const word = layout[0].toUpperCase() + layout.slice(1)
  return platform === 'ios'
    ? new RegExp(`^${word}$`)
    : new RegExp(`^${word}( address bar)?$`, 'i')
}

function nodesOf(root: LayoutNode | LayoutNode[] | undefined): LayoutNode[] {
  if (root == null) return []
  if (Array.isArray(root)) return root.flatMap(nodesOf)
  return [root, ...nodesOf(root.children)]
}

function saysOf(node: LayoutNode): string[] {
  const attributes = node.attributes ?? {}
  return [
    node.text,
    node.id,
    attributes.text,
    attributes.label,
    attributes['content-desc'],
    attributes.accessibilityText
  ].filter((say): say is string => typeof say === 'string' && say !== '')
}

const ON = new Set<unknown>([true, 'true', '1', 'On', 'Selected', 'selected'])

function isOn(node: LayoutNode): boolean {
  const attributes = node.attributes ?? {}
  return [
    node.checked,
    node.selected,
    node.value,
    attributes.checked,
    attributes.selected,
    attributes.value
  ].some(value => ON.has(value))
}

/**
 * Which of `layouts` the settings screen shows as chosen: the option whose
 * label node, or a node under it, is checked or selected. Chrome marks a
 * radio button beside the label, so there the label's parent counts too,
 * unless it holds another option. Undefined when none or more than one
 * reads as chosen, so a screen the rig cannot read is never taken for a
 * layout.
 */
export function chosenLayout(
  root: LayoutNode | LayoutNode[] | undefined,
  platform: 'ios' | 'android',
  layouts: ToolbarLayout[]
): ToolbarLayout | undefined {
  const nodes = nodesOf(root)
  const labels = (node: LayoutNode, layout: ToolbarLayout): boolean =>
    saysOf(node).some(say => labelOf(platform, layout).test(say))
  const chosen = layouts.filter(layout => {
    const others = layouts.filter(other => other !== layout)
    const rows = nodes.filter(
      node =>
        labels(node, layout) ||
        (platform === 'android' &&
          (node.children ?? []).some(child => labels(child, layout)) &&
          !nodesOf(node).some(part =>
            others.some(other => labels(part, other))
          ))
    )
    return nodesOf(rows).some(isOn)
  })
  return chosen.length === 1 ? chosen[0] : undefined
}

const sized = (at: Bounds | undefined): at is Bounds =>
  at != null && at.width > 0 && at.height > 0

const inside = (at: Bounds, outer: Bounds): boolean =>
  at.x >= outer.x &&
  at.y >= outer.y &&
  at.x + at.width <= outer.x + outer.width &&
  at.y + at.height <= outer.y + outer.height

const samePlace = (a: Bounds, b: Bounds): boolean =>
  Math.abs(a.x - b.x) <= 1 &&
  Math.abs(a.y - b.y) <= 1 &&
  Math.abs(a.width - b.width) <= 1 &&
  Math.abs(a.height - b.height) <= 1

/** A node of the page's own content, and where it is drawn. */
export interface Listed {
  node: LayoutNode
  place: Bounds
}

/**
 * The sized nodes of a page, without its navigation bar and toolbars. iOS
 * lists what a cell off the screen holds at places it is not drawn at, so a
 * node outside its cell is taken to be where the cell is.
 */
function listedIn(root: LayoutNode | LayoutNode[] | undefined): Listed[] {
  const listed: Listed[] = []
  const walk = (node: LayoutNode, outer: Bounds | undefined): void => {
    if (node.type === 'NavigationBar' || node.type === 'Toolbar') return
    const own = sized(node.bounds) ? node.bounds : undefined
    const cell = node.type === 'Cell' ? own : outer
    const place =
      cell != null && (own == null || !inside(own, cell)) ? cell : own
    if (place != null) listed.push({ node, place })
    for (const child of node.children ?? []) walk(child, cell)
  }
  for (const node of [root ?? []].flat()) walk(node, undefined)
  return listed
}

/**
 * The top of the search bar iOS 27 floats over the foot of a list. The
 * toolbar that holds it is listed as large as the screen, so the bar is the
 * outermost part of it that is no taller than a bar.
 */
function floatingBarTop(
  root: LayoutNode | LayoutNode[] | undefined,
  screen: Bounds
): number | undefined {
  const tops: number[] = []
  const walk = (
    node: LayoutNode,
    inToolbar: boolean,
    outer: Bounds | undefined
  ): void => {
    const at = node.bounds
    const bar =
      outer ??
      (inToolbar && sized(at) && at.height < screen.height / 4 ? at : undefined)
    if (inToolbar && node.type === 'SearchField') {
      const top = (bar ?? at)?.y
      if (top != null && top > screen.y + screen.height / 2) tops.push(top)
    }
    for (const child of node.children ?? [])
      walk(child, inToolbar || node.type === 'Toolbar', bar)
  }
  for (const node of [root ?? []].flat()) walk(node, false, undefined)
  return tops.length === 0 ? undefined : Math.min(...tops)
}

/** A list on screen: the part of the screen its rows show in, and its nodes. */
interface ShownList {
  screen: Bounds
  top: number
  foot: number
  /** Where across the screen a swipe moves it. */
  x: number
  listed: Listed[]
}

/** The list of an iPhone's Settings page, between the bars over it. */
function settingsList(root: LayoutNode): ShownList | undefined {
  const nodes = nodesOf(root)
  const screen = nodes.find(node => node.type === 'Application')?.bounds
  if (!sized(screen)) return undefined
  const bars = nodes.flatMap(({ type, bounds }) =>
    type === 'NavigationBar' && sized(bounds) ? [bounds.y + bounds.height] : []
  )
  return {
    screen,
    top: Math.max(screen.y, ...bars),
    foot: floatingBarTop(root, screen) ?? screen.y + screen.height,
    x: screen.x + screen.width / 2,
    listed: listedIn(root)
  }
}

/** The different `words`, or `none` when there are none, for a failure to name. */
const named = (words: string[], none: string): string =>
  words.length === 0 ? none : [...new Set(words)].join(', ')

/** The labels drawn between `top` and `foot`, for a failure to name. */
function labelsShown(listed: Listed[], top: number, foot: number): string {
  const labels = listed
    .filter(({ place }) => place.y + place.height > top && place.y < foot)
    .map(({ node }) => (node.type === 'Application' ? '' : node.text))
    .filter((text): text is string => text != null && text !== '')
  return named(labels.slice(0, 30), 'no label')
}

/** A list that ended without what was looked for in it. */
class ListEnded extends Error {}

/**
 * Scrolls a list, an iPhone's Settings page unless `listOf` finds another,
 * until what `pick` finds is wholly on screen, clear
 * of the bars over the list, and in the same place in two looks running, so
 * a tap does not land on a list still moving. Returns that place and the
 * tree it was read from. Fails at the budget, or once two swipes running
 * move nothing.
 */
export async function bringOnScreen(
  m: any,
  what: string,
  pick: (listed: Listed[]) => Listed[],
  budgetMs: number,
  clock: Clock = REAL_CLOCK,
  listOf: (tree: LayoutNode) => ShownList | undefined = settingsList
): Promise<{ place: Bounds; tree: LayoutNode }> {
  const until = clock.now() + budgetMs
  let last: Bounds | undefined
  let swipes = 0
  let before: string | undefined
  let unmoved = 0
  let shown = 'no screen'
  while (clock.now() < until) {
    const tree = (await m.hierarchy()) as LayoutNode
    const list = listOf(tree)
    if (list == null) {
      shown = onScreen(tree)
      await clock.pause(LOOK_AGAIN_MS)
      continue
    }
    const { screen, top, foot, x, listed } = list
    shown = labelsShown(listed, top, foot)
    const found = pick(listed)
    const at = found.find(
      ({ place }) => place.y >= top && place.y + place.height <= foot
    )?.place
    if (at != null) {
      if (last != null && samePlace(last, at)) return { place: at, tree }
      last = at
      before = undefined
      await clock.pause(LOOK_AGAIN_MS)
      continue
    }
    last = undefined
    const now = JSON.stringify(
      listed.map(({ node, place }) => [node.text, place.y])
    )
    unmoved = now === before ? unmoved + 1 : 0
    if (unmoved === 2)
      throw new ListEnded(
        `${what} is not in the list: it ended after ${swipes} swipes, showing ${shown}`
      )
    before = now
    const half = (foot - top) / 2
    const above = found.length > 0 && found[0].place.y < top
    const [start, end] = safeStroke(
      top + half * (above ? 0.5 : 1.5),
      top + half * (above ? 1.5 : 0.5),
      screen
    )
    const across = Math.round(((x - screen.x) / screen.width) * 100)
    const point = (y: number): string =>
      `${across}%,${(((y - screen.y) / screen.height) * 100).toFixed(1)}%`
    await m.swipe({ start: point(start), end: point(end), duration: DRAG_MS })
    swipes++
  }
  throw new Error(
    `${what} was not on screen and at rest within ${budgetMs / 1000} s and ${swipes} swipes, showing ${shown}`
  )
}

async function tapCentre(m: any, at: Bounds): Promise<void> {
  const x = Math.round(at.x + at.width / 2)
  const y = Math.round(at.y + at.height / 2)
  await m.tapOn({ point: `${x},${y}` })
}

/** Taps the row `name` of a Settings list and sees the page it names open. */
async function openPage(
  m: any,
  name: string,
  budgetMs: number,
  clock: Clock
): Promise<void> {
  let bars: string[] = []
  for (let tap = 0; tap < 2; tap++) {
    const { place } = await bringOnScreen(
      m,
      `Settings’ ${name} row`,
      listed => listed.filter(({ node }) => saysOf(node).includes(name)),
      budgetMs,
      clock
    )
    await tapCentre(m, place)
    const until = clock.now() + PAGE_MS
    while (clock.now() < until) {
      await clock.pause(LOOK_AGAIN_MS)
      bars = nodesOf((await m.hierarchy()) as LayoutNode)
        .filter(node => node.type === 'NavigationBar')
        .flatMap(saysOf)
      if (bars.includes(name)) return
    }
  }
  throw new Error(
    `two taps on Settings’ ${name} row did not open its page: the navigation bar shows ${named(bars, 'nothing')}`
  )
}

/** The cell that holds Safari's three layouts side by side. */
const PICKER = 'SEARCH_POSITION'
/** The layouts in that cell, from left to right. */
const PICKER_ORDER: ToolbarLayout[] = ['compact', 'bottom', 'top']

/**
 * Settings > Apps > Safari, scrolled to its Tabs layouts. Returns the tree
 * with the picker on screen.
 */
async function openSafariTabs(m: any, clock: Clock): Promise<LayoutNode> {
  await m.launchApp({ appId: 'com.apple.Preferences', stopApp: true })
  await openPage(m, 'Apps', APPS_MS, clock)
  await openPage(m, 'Safari', SAFARI_MS, clock)
  const { tree } = await bringOnScreen(
    m,
    'Safari’s toolbar layout picker',
    listed => {
      const cells = listed.filter(({ node }) => node.id === PICKER)
      // A Settings version without that cell is read by an option's label.
      return cells.length > 0
        ? cells
        : listed.filter(({ node }) => node.text === 'Compact')
    },
    PICKER_MS,
    clock
  )
  return tree
}

/**
 * Where to tap for a layout. In Safari's picker it is the option's label
 * when that is listed inside the cell, else the option's third of the cell:
 * a label's bounds are not always where it is drawn.
 */
export function optionPlace(
  tree: LayoutNode | LayoutNode[] | undefined,
  platform: 'ios' | 'android',
  layout: ToolbarLayout
): Bounds | undefined {
  const says = labelOf(platform, layout)
  const nodes = nodesOf(tree)
  const options = nodes
    .filter(node => saysOf(node).some(say => says.test(say)))
    .filter(node => platform === 'android' || node.type === 'StaticText')
    .map(node => node.bounds)
    .filter(sized)
  const cell = nodes.find(node => node.id === PICKER)?.bounds
  if (platform === 'android' || !sized(cell)) return options[0]
  const width = cell.width / PICKER_ORDER.length
  return (
    options.find(at => inside(at, cell)) ?? {
      ...cell,
      x: cell.x + width * PICKER_ORDER.indexOf(layout),
      width
    }
  )
}

/** Whether a node has the Android resource id `name`, whichever app's it is. */
const hasId = (node: LayoutNode, ...names: string[]): boolean =>
  names.includes(node.id?.split('/').at(-1) ?? '')

/** The app whose resource ids a node carries. */
const appOf = (node: LayoutNode): string | undefined =>
  /^([\w.]+):id\//.exec(node.id ?? '')?.[1]

/** An Android tree's windows: Chrome's, its menu's, the system bars, an edge panel. */
function androidWindows(root: LayoutNode): LayoutNode[] {
  return sized(root.bounds)
    ? [root]
    : (root.children ?? []).flatMap(androidWindows)
}

/** An Android screen, and the system's status and navigation bars on it. */
function screenAndBars(root: LayoutNode): {
  screen: Bounds
  bars: LayoutNode[]
} {
  const windows = androidWindows(root)
  const places = windows.map(({ bounds }) => bounds).filter(sized)
  const screen: Bounds = {
    x: 0,
    y: 0,
    width: Math.max(0, ...places.map(at => at.x + at.width)),
    height: Math.max(0, ...places.map(at => at.y + at.height))
  }
  return {
    screen,
    // A taller window of the system's is the notification shade.
    bars: windows.filter(
      window =>
        (window.bounds?.height ?? 0) < screen.height / 4 &&
        nodesOf(window).some(node => appOf(node) === 'com.android.systemui')
    )
  }
}

/** The windows that hold no other app's ids. A menu's may hold none at all. */
function chromeWindows(root: LayoutNode): LayoutNode[] {
  return androidWindows(root).filter(window =>
    nodesOf(window).every(node =>
      [undefined, 'android', 'com.android.chrome'].includes(appOf(node))
    )
  )
}

/** The labels on an Android screen, without the system bars', for a failure to name. */
function onScreen(root: LayoutNode): string {
  const { bars } = screenAndBars(root)
  return labelsShown(
    androidWindows(root)
      .filter(window => !bars.includes(window))
      .flatMap(window => listedIn(window)),
    -Infinity,
    Infinity
  )
}

/** `node` as a list, clear of the system bars, which can lie over its ends. */
function androidList(root: LayoutNode, node: LayoutNode): ShownList {
  const { screen, bars } = screenAndBars(root)
  const own = node.bounds ?? screen
  let top = own.y
  let foot = own.y + own.height
  for (const { bounds: bar } of bars) {
    if (bar == null || bar.width < screen.width) continue
    if (bar.y <= 0) top = Math.max(top, bar.y + bar.height)
    else foot = Math.min(foot, bar.y)
  }
  return { screen, top, foot, x: own.x + own.width / 2, listed: listedIn(node) }
}

/**
 * Items of Chrome's menu that neither its toolbar nor its settings show, so
 * two of them together are the menu.
 */
const MENU_ITEM =
  /^(New tab|New Incognito tab|History|Bookmarks|Recent tabs|Find in page|Desktop site|Help (&|and) feedback)$/i

/** The nodes of Chrome's own controls, without the web page and the toolbar. */
function besidePage(node: LayoutNode): LayoutNode[] {
  if (hasId(node, 'compositor_view_holder', 'control_container')) return []
  return [node, ...(node.children ?? []).flatMap(besidePage)]
}

/**
 * The list of Chrome's open menu, or undefined while the menu is shut. The
 * ids are the ones Chrome publishes, not yet seen on a phone, so a menu
 * under other ids is known by the items it shows.
 */
function menuList(root: LayoutNode): ShownList | undefined {
  for (const window of chromeWindows(root)) {
    const nodes = besidePage(window)
    const list = nodes.find(
      node => hasId(node, 'app_menu_list') && sized(node.bounds)
    )
    if (list != null) return androidList(root, list)
    const items = nodes.filter(
      node =>
        (node.text ?? '') !== '' &&
        (hasId(node, 'menu_item_text') || MENU_ITEM.test(node.text ?? ''))
    )
    if (new Set(items.map(node => node.text)).size < 2) continue
    // The innermost node that holds them all; a parent comes before its children.
    const holder = nodes
      .filter(node => {
        const held = new Set(nodesOf(node))
        return sized(node.bounds) && items.every(item => held.has(item))
      })
      .at(-1)
    if (holder != null) return androidList(root, holder)
  }
  return undefined
}

const menuButton = (root: LayoutNode): Bounds | undefined =>
  chromeWindows(root)
    .flatMap(nodesOf)
    .find(node => hasId(node, 'menu_button') && sized(node.bounds))?.bounds

/**
 * The list of a page of Chrome's settings, or undefined while a tab or the
 * menu is still in front, or the page lists nothing yet.
 */
function chromeSettingsList(root: LayoutNode): ShownList | undefined {
  if (menuButton(root) != null || menuList(root) != null) return undefined
  const windows = chromeWindows(root)
  const area = ({ bounds: at }: LayoutNode): number =>
    at == null ? 0 : at.width * at.height
  const largest = (nodes: LayoutNode[]): LayoutNode | undefined =>
    [...nodes].sort((a, b) => area(b) - area(a))[0]
  const page =
    largest(
      windows
        .flatMap(nodesOf)
        .filter(({ type }) =>
          /^(RecyclerView|ListView|ScrollView)$/.test(type ?? '')
        )
    ) ?? largest(windows)
  if (page == null) return undefined
  const list = androidList(root, page)
  return list.listed.some(({ node }) => (node.text ?? '') !== '')
    ? list
    : undefined
}

/** Looks until `find` finds something or the budget is spent, and gives the last look. */
async function lookFor<T>(
  m: any,
  find: (tree: LayoutNode) => T | undefined,
  budgetMs: number,
  clock: Clock
): Promise<{ found?: T; tree: LayoutNode }> {
  const until = clock.now() + budgetMs
  for (;;) {
    const tree = (await m.hierarchy()) as LayoutNode
    const found = find(tree)
    if (found != null || clock.now() >= until) return { found, tree }
    await clock.pause(LOOK_AGAIN_MS)
  }
}

/**
 * Starts Chrome on a tab, past its first-run questions and any screen over
 * the tab, and returns its menu button's place.
 */
async function openChromeTab(m: any, clock: Clock): Promise<Bounds> {
  // Started afresh, since Chrome comes back on the settings page a failure
  // left it on, which has no menu button.
  await m.launchApp({ appId: 'com.android.chrome', stopApp: true })
  const look = async (): Promise<{ found?: Bounds; tree: LayoutNode }> =>
    await lookFor(m, menuButton, CHROME_MENU_MS, clock)
  let { found, tree } = await look()
  if (found != null) return found
  await pastFirstRun(m)
  ;({ found, tree } = await look())
  for (let backs = 0; found == null; backs++) {
    // Back on a first-run screen can close Chrome.
    if (nodesOf(tree).some(node => hasId(node, 'fre_pager', 'terms_accept')))
      throw new Error(
        `Chrome’s first-run questions were not answered, showing ${onScreen(tree)}`
      )
    if (backs === 3)
      throw new Error(
        `Chrome shows no menu button after going back ${backs} times, showing ${onScreen(tree)}`
      )
    await m.back()
    ;({ found, tree } = await look())
  }
  return found
}

/** Opens Chrome's menu and sees it open. */
async function openChromeMenu(m: any, clock: Clock): Promise<void> {
  let button = await openChromeTab(m, clock)
  const shown: string[] = []
  for (let tap = 0; tap < 2; tap++) {
    await tapCentre(m, button)
    // A tap on an open menu shuts it, so the second waits the budget out.
    const { found, tree } = await lookFor(m, menuList, CHROME_MENU_MS, clock)
    if (found != null) return
    shown.push(onScreen(tree))
    button = menuButton(tree) ?? button
  }
  throw new Error(
    `Chrome’s menu did not open: after one tap on its button the screen showed ${shown[0]}; after a second, ${shown[1]}`
  )
}

/**
 * Chrome's menu > Settings > Address bar. Returns the tree with its Top and
 * Bottom choices on screen.
 */
async function openChromeAddressBar(m: any, clock: Clock): Promise<LayoutNode> {
  await openChromeMenu(m, clock)
  const labelled =
    (name: string) =>
    (listed: Listed[]): Listed[] =>
      listed.filter(({ node }) => saysOf(node).includes(name))
  const settings = await bringOnScreen(
    m,
    'Chrome’s menu opened, but its Settings item',
    labelled('Settings'),
    CHROME_MENU_MS,
    clock,
    menuList
  )
  await tapCentre(m, settings.place)
  const { place: row } = await bringOnScreen(
    m,
    'Chrome’s Address bar setting',
    labelled('Address bar'),
    ADDRESS_BAR_MS,
    clock,
    chromeSettingsList
  ).catch((error: unknown) => {
    if (!(error instanceof ListEnded)) throw error
    throw new BlockedError(
      `this phone’s Chrome has no Address bar setting, so its toolbar cannot be put at the bottom: ${error.message}`
    )
  })
  await tapCentre(m, row)

  // Both choices, in the same place in two looks: the page slides in.
  let last: Bounds[] = []
  const { found, tree } = await lookFor(
    m,
    look => {
      const choices = (['top', 'bottom'] as const)
        .map(layout => optionPlace(look, 'android', layout))
        .filter(sized)
      const still =
        choices.length === 2 &&
        last.length === 2 &&
        choices.every((at, i) => samePlace(at, last[i]))
      last = choices
      return still ? look : undefined
    },
    ADDRESS_BAR_MS,
    clock
  )
  if (found != null) return found
  const unopened = labelled('Address bar')(
    chromeSettingsList(tree)?.listed ?? []
  ).some(({ place }) => samePlace(place, row))
  if (unopened || last.length === 2)
    throw new Error(
      `Chrome’s Address bar setting did not open and come to rest, showing ${onScreen(tree)}`
    )
  throw new BlockedError(
    `this phone’s Chrome shows no Top and Bottom choice under Address bar, showing ${onScreen(tree)}`
  )
}

/**
 * The buttons of an iPhone's raw tree. iOS 27 marks the chosen layout there
 * alone: its button has the value 1 and the trait Selected. The label under
 * each button is left out, since its value is its own text.
 */
export function buttonsInRaw(raw: string): LayoutNode[] {
  return [...raw.matchAll(/<XCUIElementTypeButton\b[^>]*>/g)].map(
    ([button]) => {
      const read = (name: string): string | undefined =>
        new RegExp(`\\s${name}="([^"]*)"`).exec(button)?.[1]
      return {
        type: 'Button',
        text: read('label') ?? read('name'),
        value: read('value'),
        selected: (read('traits') ?? '').split(', ').includes('Selected')
      }
    }
  )
}

/** Where a phone marks the chosen layout: its tree, or its raw tree. */
type MarkSource = 'tree' | 'raw tree'

/** One look at the setting. */
interface SettingLook {
  source: MarkSource
  chosen?: ToolbarLayout
  /** What each option showed, for a failure to name. */
  options: string
  raw?: string
}

/**
 * Looks for the chosen layout in `tree` and, on an iPhone whose tree marks
 * none, in its raw tree. `source` keeps a later look to the one that
 * answered.
 */
async function lookAtSetting(
  m: any,
  platform: 'ios' | 'android',
  from: { tree?: LayoutNode; source?: MarkSource } = {}
): Promise<SettingLook> {
  const layouts: ToolbarLayout[] =
    platform === 'ios' ? PICKER_ORDER : ['top', 'bottom']
  const read = (source: MarkSource, nodes: LayoutNode[]): SettingLook => ({
    source,
    chosen: chosenLayout(nodes, platform, layouts),
    options: layouts
      .map(layout => {
        const says = labelOf(platform, layout)
        const marks = nodes
          .filter(node => saysOf(node).some(say => says.test(say)))
          .map(({ type, value, checked, selected, attributes }) =>
            JSON.stringify({ type, value, checked, selected, ...attributes })
          )
        return `${layout} ${named(marks, 'not listed')}`
      })
      .join('; ')
  })
  if (from.source !== 'raw tree') {
    const tree = from.tree ?? ((await m.hierarchy()) as LayoutNode)
    const look = read('tree', nodesOf(tree))
    if (platform === 'android' || from.source != null || look.chosen != null)
      return look
  }
  const raw = (await hierarchyText(m)) ?? ''
  return { ...read('raw tree', buttonsInRaw(raw)), raw }
}

/** Saves a file of the run's evidence, by name. */
export type SaveEvidence = (name: string, data: string | Buffer) => void

/** Saves what the phone shows, as `<name>.json` and `<name>.png`, and `raw` as `<name>.xml`. */
async function saveScreen(
  m: any,
  name: string,
  evidence: SaveEvidence,
  raw?: string
): Promise<void> {
  try {
    if (raw != null) evidence(`${name}.xml`, raw)
    evidence(`${name}.json`, JSON.stringify(await m.hierarchy(), null, 2))
    evidence(`${name}.png`, Buffer.from(await m.screenshot()))
  } catch {
    // The failure to report is the one being recorded, not its evidence's.
  }
}

/** The failure of a look that shows no one layout as chosen, with what it saw saved. */
async function unreadSetting(
  m: any,
  platform: 'ios' | 'android',
  look: SettingLook,
  name: string,
  evidence: SaveEvidence | undefined
): Promise<Error> {
  if (evidence != null) await saveScreen(m, name, evidence, look.raw)
  return new Error(
    `could not read which toolbar layout the ${platform === 'ios' ? 'Safari Tabs' : 'Chrome Address bar'} setting has chosen from the phone’s ${look.source}: ${look.options}`
  )
}

/** What a caller of `setToolbarLayout` may pass. */
export interface SetLayoutOptions {
  /** Told the layout the phone is in, before anything is tapped. */
  onFound?: (found: ToolbarLayout) => void | Promise<void>
  evidence?: SaveEvidence
  clock?: Clock
}

/**
 * Sets the phone browser's toolbar layout through the system and browser
 * settings, reading the chosen option before and after the tap. Returns the
 * layout the phone was in (`found`) and the layout read back (`now`), which
 * keys the caller's readings. Leaves the settings screen open, and the phone
 * in the new layout: `eachToolbarLayout` puts the phone's own back.
 */
export async function setToolbarLayout(
  m: any,
  platform: 'ios' | 'android',
  layout: ToolbarLayout,
  options: SetLayoutOptions = {}
): Promise<{ found: ToolbarLayout; now: ToolbarLayout }> {
  const { onFound, evidence, clock = REAL_CLOCK } = options
  if (platform === 'android' && layout === 'compact')
    throw new Error('Chrome on Android has no compact toolbar layout')
  const tree =
    platform === 'ios'
      ? await openSafariTabs(m, clock)
      : await openChromeAddressBar(m, clock)
  const unread = `toolbar-unread-${layout}`
  const first = await lookAtSetting(m, platform, { tree })
  const found = first.chosen
  if (found == null)
    throw await unreadSetting(m, platform, first, unread, evidence)
  await onFound?.(found)
  if (found === layout) return { found, now: found }

  const place = optionPlace(tree, platform, layout)
  if (place == null)
    throw new Error(`the toolbar layout setting lists no ${layout} option`)
  await tapCentre(m, place)
  const until = clock.now() + READ_BACK_MS
  let look: SettingLook
  do {
    await clock.pause(LOOK_AGAIN_MS)
    look = await lookAtSetting(m, platform, { source: first.source })
    if (look.chosen === layout) return { found, now: layout }
  } while (clock.now() < until)
  if (look.chosen == null)
    throw await unreadSetting(m, platform, look, unread, evidence)
  throw new Error(
    `the browser toolbar layout reads ${look.chosen} after choosing ${layout}`
  )
}

/**
 * Runs `body` once per toolbar layout of the phone's browser, set through
 * the phone's settings and named by the layout read back, then puts the
 * phone's own layout back, whether or not `body` passed. A phone that cannot
 * be put back fails the run.
 *
 * Saves `toolbar-original.json` and `settings-before.png` before the first
 * tap, `toolbar-failed.json` and `.png` when a layout fails, before its own
 * is put back, and `settings-after.png` once that reads as chosen again.
 */
export async function eachToolbarLayout(
  m: any,
  phone: {
    platform: 'ios' | 'android'
    appId: string
    evidence: SaveEvidence
    clock?: Clock
  },
  body: (layout: ToolbarLayout) => Promise<void>
): Promise<void> {
  const { platform, appId, evidence, clock } = phone
  const shoot = async (name: string): Promise<void> => {
    evidence(name, Buffer.from(await m.screenshot()))
  }
  let original: ToolbarLayout | undefined
  // The layouts the phone may be in: more than one once a tap was not read back.
  let maybeIn: ToolbarLayout[] = []
  const failures: unknown[] = []
  try {
    for (const wanted of TOOLBAR_LAYOUTS[platform]) {
      const { now } = await setToolbarLayout(m, platform, wanted, {
        evidence,
        clock,
        onFound: async found => {
          maybeIn = [...new Set([found, wanted])]
          if (original != null) return
          original = found
          evidence(
            'toolbar-original.json',
            JSON.stringify({ platform, layout: found }, null, 2) + '\n'
          )
          await shoot('settings-before.png')
        }
      })
      maybeIn = [now]
      await m.launchApp({ appId, stopApp: false })
      await body(now)
    }
  } catch (error) {
    failures.push(error)
    // The runner looks at the phone only after the layout is put back.
    await saveScreen(m, 'toolbar-failed', evidence)
  }
  if (original != null) {
    const own: ToolbarLayout = original
    const restore = async (): Promise<void> => {
      await setToolbarLayout(m, platform, own, { evidence, clock })
    }
    let restored = false
    try {
      // The second try starts the settings afresh.
      await restore().catch(restore)
      restored = true
    } catch (error) {
      const during =
        failures.length === 0 ? '' : `; before that: ${String(failures[0])}`
      failures.unshift(
        new Error(
          `the phone was left in ${maybeIn.join(' or ')}, its own layout is ${own}: ${String(error)}${during}`,
          { cause: failures[0] ?? error }
        )
      )
    }
    try {
      if (restored) await shoot('settings-after.png')
      await m.launchApp({ appId, stopApp: false })
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw failures[0]
}
