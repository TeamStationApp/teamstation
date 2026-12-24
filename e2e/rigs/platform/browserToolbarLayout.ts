import { BlockedError } from '../../core/result'
import { hierarchyText } from '../../core/typeInto'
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
 * label node, or a node under it, is checked or selected. Undefined when
 * none or more than one reads as chosen, so a screen the rig cannot read
 * is never taken for a layout.
 */
export function chosenLayout(
  root: LayoutNode | LayoutNode[] | undefined,
  platform: 'ios' | 'android',
  layouts: ToolbarLayout[]
): ToolbarLayout | undefined {
  const nodes = nodesOf(root)
  const chosen = layouts.filter(layout => {
    const label = labelOf(platform, layout)
    return nodes.some(
      node =>
        saysOf(node).some(say => label.test(say)) &&
        (isOn(node) || nodesOf(node.children).some(isOn))
    )
  })
  return chosen.length === 1 ? chosen[0] : undefined
}

const visible = async (
  m: any,
  text: string,
  timeout = 1500
): Promise<boolean> =>
  await m.assertVisible({ text, timeout }).then(
    () => true,
    () => false
  )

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

/** The screen, and the part of it a Settings list shows between its bars. */
function windowOf(
  root: LayoutNode | LayoutNode[] | undefined
): { screen: Bounds; top: number; foot: number } | undefined {
  const nodes = nodesOf(root)
  const screen = nodes.find(node => node.type === 'Application')?.bounds
  if (!sized(screen)) return undefined
  const bars = nodes.flatMap(({ type, bounds }) =>
    type === 'NavigationBar' && sized(bounds) ? [bounds.y + bounds.height] : []
  )
  return {
    screen,
    top: Math.max(screen.y, ...bars),
    foot: floatingBarTop(root, screen) ?? screen.y + screen.height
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

/**
 * Scrolls a Settings list until what `pick` finds is wholly on screen, clear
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
  clock: Clock = REAL_CLOCK
): Promise<{ place: Bounds; tree: LayoutNode }> {
  const until = clock.now() + budgetMs
  let last: Bounds | undefined
  let swipes = 0
  let before: string | undefined
  let unmoved = 0
  let shown = 'no screen'
  while (clock.now() < until) {
    const tree = (await m.hierarchy()) as LayoutNode
    const window = windowOf(tree)
    if (window == null) {
      await clock.pause(LOOK_AGAIN_MS)
      continue
    }
    const { screen, top, foot } = window
    const listed = listedIn(tree)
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
      throw new Error(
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
    const point = (y: number): string =>
      `50%,${(((y - screen.y) / screen.height) * 100).toFixed(1)}%`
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

/** Chrome's menu > Settings > Address bar. */
async function openChromeAddressBar(m: any): Promise<void> {
  await m.launchApp({ appId: 'com.android.chrome', stopApp: false })
  await m.tapOn({ id: '.*menu_button', timeout: 10000 })
  await m.tapOn({ text: 'Settings' })
  const found: boolean = await m
    .scrollUntilVisible({
      element: { text: 'Address bar' },
      direction: 'DOWN',
      timeout: 15000
    })
    .then(
      () => true,
      () => false
    )
  if (!found)
    throw new BlockedError(
      'this phone’s Chrome has no Address bar setting, so its toolbar cannot be put at the bottom'
    )
  await m.tapOn({ text: 'Address bar' })
  if (!(await visible(m, '(?i)(Top|Bottom)( address bar)?', 10000)))
    throw new BlockedError(
      'this phone’s Chrome shows no Top or Bottom choice under Address bar'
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

/** The failure of a look that shows no one layout as chosen, with what it saw saved. */
async function unreadSetting(
  m: any,
  platform: 'ios' | 'android',
  look: SettingLook,
  name: string,
  evidence: SaveEvidence | undefined
): Promise<Error> {
  if (evidence != null)
    try {
      if (look.raw != null) evidence(`${name}.xml`, look.raw)
      evidence(`${name}.json`, JSON.stringify(await m.hierarchy(), null, 2))
      evidence(`${name}.png`, Buffer.from(await m.screenshot()))
    } catch {
      // The failure to report is the setting's, not its evidence's.
    }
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
  let tree: LayoutNode
  if (platform === 'ios') tree = await openSafariTabs(m, clock)
  else {
    await openChromeAddressBar(m)
    tree = (await m.hierarchy()) as LayoutNode
  }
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
 * tap, and `settings-after.png` once the phone's own layout reads as chosen
 * again.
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
