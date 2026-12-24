/**
 * Brings a node of a phone's hierarchy clear of the floating tab bar, the
 * system bars and, when asked, the app's header, before a spec taps or reads
 * it: `scrollUntilVisible` stops as soon as a node is in the tree, which can
 * be under the tab bar or Android's navigation bar, where a tap lands on the
 * bar instead. Everything is in the hierarchy's own units (pixels on
 * Android, points on iOS), which are the units `swipe` takes.
 */

/** A node of a device's hierarchy, as far as the clear band reads it. */
export interface ClearNode {
  text?: string
  accessibilityText?: string
  id?: string
  type?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: ClearNode[]
}

export type Bounds = NonNullable<ClearNode['bounds']>

/** The rows of the screen a node may sit in and be tapped or read. */
export interface Band {
  top: number
  bottom: number
}

/** How `scrollIntoClearView` finds its node. */
export type ClearSelector =
  { text: string } | { id: string } | { label: string }

export interface ClearViewOptions {
  /** The header's labels, as `headerBottom` takes them. */
  heads?: RegExp[]
  /** Drags before giving up; 6 when not given. */
  maxDrags?: number
}

/** A node that the page never brought into the clear band. */
export class NotClearError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NotClearError'
  }
}

/** Every node of a hierarchy, the root first. */
export function flattenClear(node: ClearNode): ClearNode[] {
  return [node, ...(node.children ?? []).flatMap(flattenClear)]
}

/** The top of the floating tab bar, or Infinity where none is drawn. */
export function tabBarTop(nodes: ClearNode[]): number {
  return Math.min(
    ...nodes
      .filter(
        node => node.text === 'Tab Bar' || (node.id ?? '').startsWith('tab-')
      )
      .map(node => node.bounds?.y ?? Infinity)
  )
}

/**
 * The lowest bottom edge of a node `heads` names in the screen's top third,
 * or 0. Every match counts, not the first: a phone with three-button
 * navigation lists its bar's own Back, at the foot of the screen, before
 * the app's.
 */
export function headerBottom(
  nodes: ClearNode[],
  heads: RegExp[],
  screen: { height: number }
): number {
  return Math.max(
    0,
    ...nodes
      .filter(
        node =>
          node.bounds != null &&
          node.bounds.height > 0 &&
          node.bounds.y + node.bounds.height <= screen.height / 3 &&
          [node.text, node.accessibilityText].some(
            said => said != null && heads.some(pattern => pattern.test(said))
          )
      )
      .map(node => node.bounds!.y + node.bounds!.height)
  )
}

/**
 * The application's frame: the Application node's bounds, else the largest
 * width and height any node reports.
 */
export function frameOf(nodes: ClearNode[]): Bounds {
  const app = nodes.find(
    node => node.type === 'Application' && node.bounds != null
  )?.bounds
  if (app != null) return app
  let width = 0
  let height = 0
  for (const node of nodes) {
    width = Math.max(width, node.bounds?.width ?? 0)
    height = Math.max(height, node.bounds?.height ?? 0)
  }
  return { x: 0, y: 0, width, height }
}

const STATUS_BAR = /(^|[:/])(status_bar(_container)?|statusBarBackground)$/
const NAVIGATION_BAR = /(^|[:/])navigationBarBackground$/

/** The top or bottom of the first bar `isBar` names, or undefined. */
function edgeOf(
  nodes: ClearNode[],
  isBar: (node: ClearNode) => boolean,
  edge: 'top' | 'bottom'
): number | undefined {
  const box = nodes.find(
    node => node.bounds != null && node.bounds.height > 0 && isBar(node)
  )?.bounds
  if (box == null) return undefined
  return edge === 'top' ? box.y : box.y + box.height
}

const statusBar = (node: ClearNode): boolean =>
  node.type === 'StatusBar' || STATUS_BAR.test(node.id ?? '')
const navigationBar = (node: ClearNode): boolean =>
  NAVIGATION_BAR.test(node.id ?? '')

/**
 * Where a node may sit: below the header (when `heads` names it and it is
 * found), else below the status bar, else below the frame's top; above the
 * floating tab bar, Android's navigation bar and the frame's foot, whichever
 * is highest. Each edge is moved in by 2 % of the screen's height, which
 * keeps a node off the edge.
 */
export function clearBand(
  nodes: ClearNode[],
  screen: { height: number },
  heads?: RegExp[]
): Band {
  const frame = frameOf(nodes)
  const margin = screen.height * 0.02
  const bottom = Math.min(
    tabBarTop(nodes),
    edgeOf(nodes, navigationBar, 'top') ?? Infinity,
    frame.y + frame.height
  )
  const header = heads == null ? 0 : headerBottom(nodes, heads, screen)
  const top = header > 0 ? header : (edgeOf(nodes, statusBar, 'bottom') ?? 0)
  return { top: top + margin, bottom: bottom - margin }
}

/** Whether the node's whole box is inside the band. */
export function clearOf(node: ClearNode | Bounds, band: Band): boolean {
  const box = 'y' in node ? node : node.bounds
  if (box == null) return false
  return box.y >= band.top && box.y + box.height <= band.bottom
}

/** The first node with a height that `selector` names, or undefined. */
export function findClear(
  nodes: ClearNode[],
  selector: ClearSelector
): ClearNode | undefined {
  const shown = (node: ClearNode): boolean =>
    node.bounds != null && node.bounds.height > 0
  if ('id' in selector)
    return nodes.find(node => shown(node) && node.id === selector.id)
  if ('label' in selector) {
    // Android names a node's label its accessibilityText; an iPhone's tree
    // gives the label as the node's text (Filter stats, E4 on iOS 27).
    const pattern = new RegExp(selector.label, 's')
    return nodes.find(node => {
      const label = node.accessibilityText ?? node.text
      return shown(node) && label != null && pattern.test(label)
    })
  }
  const pattern = new RegExp(`^(?:${selector.text})$`, 's')
  return nodes.find(
    node =>
      shown(node) &&
      [node.text, node.accessibilityText].some(
        said => said != null && pattern.test(said)
      )
  )
}

/** The selector as maestro-d's `scrollUntilVisible` element takes it. */
function elementOf(selector: ClearSelector): { text: string } | { id: string } {
  if ('id' in selector) return { id: selector.id }
  if ('label' in selector) return { text: selector.label }
  return { text: selector.text }
}

const nameOf = (selector: ClearSelector): string =>
  'id' in selector
    ? `#${selector.id}`
    : 'label' in selector
      ? `label ${selector.label}`
      : `"${selector.text}"`

/**
 * The drag that brings `box` into `band` on a screen `width` wide: up from
 * just above the band's foot when the node is below it, down from just
 * under its top when above, by what is still to go plus `slop` (what a drag
 * loses before the page moves), kept inside the band. Undefined when the
 * node is already clear.
 */
export function dragToClear(
  box: Bounds,
  band: Band,
  width: number,
  slop: number
): { startX: number; startY: number; endX: number; endY: number } | undefined {
  const below = box.y + box.height - band.bottom
  const above = band.top - box.y
  const x = Math.round(width / 2)
  const inset = (band.bottom - band.top) * 0.05
  if (below > 0) {
    const from = band.bottom - inset
    const to = Math.max(band.top, from - below - slop)
    return {
      startX: x,
      startY: Math.round(from),
      endX: x,
      endY: Math.round(to)
    }
  }
  if (above > 0) {
    const from = band.top + inset
    const to = Math.min(band.bottom, from + above + slop)
    return {
      startX: x,
      startY: Math.round(from),
      endX: x,
      endY: Math.round(to)
    }
  }
  return undefined
}

/**
 * Reads the hierarchy, finds the node `selector` names and, while it is
 * absent or not clear of the bars, drags the page by what is still to go,
 * slowly enough not to fling, reading the tree again once the page is
 * still. Each drag adds the touch slop (what a drag loses before the page
 * moves), first a guess, then what the last drag fell short by. An absent
 * node is scrolled toward with `scrollUntilVisible`. Each drag or scroll
 * counts toward `maxDrags` (6); past it, a `NotClearError` names the last
 * bounds and band. Answers the node's bounds once clear.
 */
export async function scrollIntoClearView(
  m: any,
  selector: ClearSelector,
  { heads, maxDrags = 6 }: ClearViewOptions = {}
): Promise<Bounds> {
  let last: { box?: Bounds; band?: Band } = {}
  let slop: number | undefined
  let prev: { y: number; way: number; length: number } | undefined
  for (let drag = 0; ; drag++) {
    const nodes = flattenClear((await m.hierarchy()) as ClearNode)
    const frame = frameOf(nodes)
    const band = clearBand(nodes, frame, heads)
    const box = findClear(nodes, selector)?.bounds
    last = { box, band }
    if (box != null && clearOf(box, band)) return box
    if (drag >= maxDrags) break
    if (box == null) {
      await m.scrollUntilVisible({ element: elementOf(selector) })
      prev = undefined
      continue
    }
    const cap = frame.height * 0.05
    slop = slop ?? frame.width * 0.02
    if (prev != null) {
      // Moved, but short: what it fell short by is the slop. Not moved at
      // all: the slop is longer than that drag.
      const moved = prev.way * (prev.y - box.y)
      if (moved > 0 && moved <= prev.length)
        slop = Math.min(prev.length - moved, cap)
      else if (moved <= 0) slop = Math.min(prev.length + 1, cap)
    }
    const swipe = dragToClear(box, band, frame.width, slop)!
    const length = Math.abs(swipe.endY - swipe.startY)
    await m.swipe({
      ...swipe,
      duration: Math.min(4000, Math.max(1000, length * 4))
    })
    await m.waitForAnimationToEnd({ timeout: 3000 })
    prev = { y: box.y, way: Math.sign(swipe.startY - swipe.endY), length }
  }
  const where =
    last.box == null
      ? 'not on screen'
      : `last at y ${last.box.y}–${last.box.y + last.box.height}`
  throw new NotClearError(
    `${nameOf(selector)} never cleared the tab bar after ${maxDrags} drags ` +
      `(${where}, band ${Math.round(last.band!.top)}–${Math.round(last.band!.bottom)})`
  )
}
