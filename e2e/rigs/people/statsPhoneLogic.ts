import { expect } from 'chai'

/**
 * The stats tables on a phone, as values: a maestro-d hierarchy flattened,
 * which of its nodes are on screen clear of the bars, the figures beside a
 * row, and the orders and places the stats specs check. Imports no driver.
 */

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface Node {
  text?: string
  type?: string
  id?: string
  bounds?: Bounds
  children?: Node[]
}

export interface Screen {
  width: number
  height: number
}

/**
 * How much of the screen counts as the page: below `top` and above
 * `bottom` from the foot, clear of the bars. A button may run past the
 * right edge when `buttonsOverflow` is set, as a frozen name's does.
 */
export interface Clearance {
  top: number
  bottom: number
  buttonsOverflow?: boolean
}

/**
 * Below the header and above the foot's bars: what the frozen tables'
 * checks count as on screen, as they did on a reserved iPhone, in the app
 * and in Safari alike; page swipes run a tenth of the way across.
 */
export const READER_LAYOUT: {
  clear: (native: boolean) => Clearance
  scrollX: (screen: Screen) => number
} = {
  clear: () => ({ top: 80, bottom: 40 }),
  scrollX: () => 0.1
}

/** Points a node needs free above and below it, beside its own height. */
export interface Room {
  above?: number
  below?: number
}

/**
 * The page's own bars in a phone's browser, from its hierarchy: `top` is the
 * foot of the header, or of the section strip where that is docked under it;
 * `foot` is the top of the tab bar. Undefined on a page with no tab bar, such
 * as the replay. The browser's own Back button, under the tab bar, is not
 * the header's.
 */
export function pageBars(
  nodes: Node[]
): { top: number; foot: number } | undefined {
  const tab = (name: string): Bounds[] =>
    nodes.flatMap(node =>
      node.type === 'Button' && node.text === name && node.bounds != null
        ? [node.bounds]
        : []
    )
  const homes = tab('Home')
  const bar = tab('Search').find(search =>
    homes.some(home => home.y === search.y && home.height === search.height)
  )
  if (bar == null) return undefined
  const feet = (named: RegExp, from: number): number[] =>
    nodes.flatMap(({ text, bounds }) =>
      bounds != null && named.test(text ?? '') && bounds.y <= from
        ? [bounds.y + bounds.height]
        : []
    )
  const header = Math.max(0, ...feet(/^(Back$|Account, )/, bar.y / 2))
  if (header === 0) return undefined
  return {
    top: Math.max(header, ...feet(/^\w+ sections$/, header + 2)),
    foot: bar.y
  }
}

/** What is clear of the page's own bars, or `otherwise` where it has none. */
export function clearOfBars(
  nodes: Node[],
  screen: Screen,
  otherwise: Clearance
): Clearance {
  const bars = pageBars(nodes)
  if (bars == null) return otherwise
  return { ...otherwise, top: bars.top, bottom: screen.height - bars.foot }
}

/**
 * What is clear of the app's own tab bar, from its hierarchy: the layout's
 * `clear`, ending at the bar's top edge where that is higher. The bar is a
 * phone's `TabBar` element, lower once a scroll has made it small; without
 * one, `clear` itself.
 */
export function clearOfTabBar(
  nodes: Node[],
  screen: Screen,
  clear: Clearance
): Clearance {
  const bar = nodes.find(node => node.type === 'TabBar')?.bounds
  if (bar == null || screen.height - bar.y <= clear.bottom) return clear
  return { ...clear, bottom: screen.height - bar.y }
}

/** `clear`, less the room a node needs beside its own height. */
export function withRoom(clear: Clearance, room: Room): Clearance {
  return {
    ...clear,
    top: clear.top + (room.above ?? 0),
    bottom: clear.bottom + (room.below ?? 0)
  }
}

/** A gesture from one point to another, as maestro-d's `swipe` takes it. */
export interface Swipe {
  startX: number
  startY: number
  endX: number
  endY: number
  duration: number
}

/** Every node of a hierarchy, the root first. */
export function flatten(node: Node | undefined): Node[] {
  if (node == null) return []
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

/** The application's frame, or an iPhone's 390 × 844 when it reports none. */
export function screenOf(nodes: Node[]): Screen {
  const app = nodes.find(node => node.type === 'Application')?.bounds
  return { width: app?.width ?? 390, height: app?.height ?? 844 }
}

/** Whether `node` is on the page, clear of the bars and the screen's sides. */
export function onScreen(
  node: Node,
  screen: Screen,
  clear: Clearance
): boolean {
  const box = node.bounds
  if (box == null) return false
  return (
    box.x >= 0 &&
    ((clear.buttonsOverflow === true && node.type === 'Button') ||
      box.x + box.width <= screen.width) &&
    box.y > clear.top &&
    box.y + box.height < screen.height - clear.bottom
  )
}

/** The first, or last, node on the page whose text is `text`. */
/**
 * Whether `node` reads `text`: its own text, or, for a player's name, the
 * `Open <name>` button a cloud iPhone's tree gives in place of the name, as
 * an accessible cell hides its children there.
 */
export function reads(node: Node, text: string): boolean {
  return node.text === text || node.text === `Open ${text}`
}

/**
 * Whether a cell shows the figure `value`: its text, or the last part of the
 * screen reader's label a cloud iPhone gives it (`Casey M, IP, 0.0`).
 */
export function showsFigure(node: Node, value: string): boolean {
  return node.text === value || node.text?.split(', ').at(-1) === value
}

export function findText(
  nodes: Node[],
  text: string,
  screen: Screen,
  clear: Clearance,
  last = false
): Node | undefined {
  const matches = nodes.filter(
    node => reads(node, text) && onScreen(node, screen, clear)
  )
  return last ? matches.at(-1) : matches[0]
}

/** The vertical middle of a node. */
export function middleOf(box: Bounds): number {
  return box.y + box.height / 2
}

/**
 * The figures level with `row`, each cell's last comma-separated part: the
 * app labels a figure for a screen reader (`Hits, 2`), a browser does not.
 */
export function rowFigures(all: Node[], row: Node, tolerance = 8): string[] {
  if (row.bounds == null) return []
  const middle = middleOf(row.bounds)
  return all.flatMap(cell =>
    cell.bounds != null &&
    cell.text != null &&
    Math.abs(middleOf(cell.bounds) - middle) < tolerance
      ? [cell.text.split(', ').at(-1) ?? '']
      : []
  )
}

/**
 * Which tables' Totals rows are on the page, by the figure only that
 * table's Totals has: `tables` maps that figure to the table's name. A row
 * counts between `top` and `bottom`, clear of the pinned pills and the bars.
 */
export function totalsShown(
  all: Node[],
  tables: Map<string, string>,
  top: number,
  bottom: number
): string[] {
  const shown: string[] = []
  for (const row of all) {
    if (row.text !== 'Totals' || row.bounds == null) continue
    if (row.bounds.y < top) continue
    if (row.bounds.y + row.bounds.height >= bottom) continue
    const figures = rowFigures(all, row)
    for (const [figure, name] of tables)
      if (figures.includes(figure) && !shown.includes(name)) shown.push(name)
  }
  return shown
}

/** Whether every node is there, each one below the one before. */
export function topToBottom(nodes: Array<Node | undefined>): boolean {
  return nodes.every(
    (node, index) =>
      node?.bounds != null &&
      (index === 0 || node.bounds.y > nodes[index - 1]!.bounds!.y)
  )
}

/** Whether `text` is held at the left of the screen, as a frozen name is. */
export function heldLeft(
  node: Node | undefined,
  screen: Screen,
  share = 0.3
): boolean {
  return node?.bounds != null && node.bounds.x < screen.width * share
}

/**
 * Whether `name` sits under the head row `head` rather than a row high
 * beside it: its top no higher than the head's foot, give or take two.
 */
export function underHead(
  name: Node | undefined,
  head: Node | undefined
): boolean {
  const top = name?.bounds?.y ?? 0
  const foot = (head?.bounds?.y ?? 0) + (head?.bounds?.height ?? 0)
  return top >= foot - 2
}

/** A swipe right to left along a row at `y`, between two shares of the width. */
export function alongRow(
  screen: Screen,
  y: number,
  from = 0.8,
  to = 0.4,
  duration = 400
): Swipe {
  return {
    startX: Math.round(screen.width * from),
    startY: Math.round(y),
    endX: Math.round(screen.width * to),
    endY: Math.round(y),
    duration
  }
}

/**
 * A swipe up or down the page at `x` (a share of the width), between
 * `near` from the top and `far` from the foot.
 */
export function downPage(
  screen: Screen,
  down: boolean,
  x: number,
  near = 220,
  far = 240,
  duration = 450
): Swipe {
  const low = screen.height - far
  return {
    startX: Math.round(screen.width * x),
    startY: down ? low : near,
    endX: Math.round(screen.width * x),
    endY: down ? near : low,
    duration
  }
}

/**
 * How much of the way a swipe itself goes: Safari's page runs on after so
 * quick a swipe, for a little over twice its length in all, so a swipe of
 * the whole way would pass the middle by more than it was off, back and
 * forth without end.
 */
const SWIPED = 0.45

/**
 * A swipe that brings a node at `box` toward the middle of what is clear of
 * the bars, starting and ending inside it, at `x` (a share of the width).
 */
export function towardMiddle(
  box: Bounds,
  screen: Screen,
  clear: Clearance,
  x: number,
  duration = 400
): Swipe {
  const foot = screen.height - clear.bottom
  const middle = (clear.top + foot) / 2
  const most = (foot - clear.top) * 0.7
  const away = middleOf(box) - middle
  // Less than this is a tap, not a scroll.
  const by =
    Math.sign(away) * Math.min(most, Math.max(40, Math.abs(away) * SWIPED))
  return {
    startX: Math.round(screen.width * x),
    startY: Math.round(middle + by / 2),
    endX: Math.round(screen.width * x),
    endY: Math.round(middle - by / 2),
    duration
  }
}

/** The centre of a node, as maestro-d's `tapOn` takes a point. */
export function centreOf(node: Node): string {
  if (node.bounds == null) expect.fail(`${node.text ?? 'node'} has no bounds`)
  const { x, y, width, height } = node.bounds
  return `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`
}
