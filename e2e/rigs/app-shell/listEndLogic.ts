import { barScale, type HierarchyNode, navTop } from '../people/pinnedHeadLogic'

/** The tab bar's own nodes: the capsule, its tabs, or iOS's tab bar. */
const BAR = /^(tab-|Tab Bar$)/

/**
 * The bottom of the page's last card on the screen: the lowest node that
 * ends at or over the bar's top `nav`, past the bar's own nodes and anything
 * as tall as half the screen (the page, its scroller, its column).
 */
export function lastCardBottom(
  nodes: HierarchyNode[],
  nav: number,
  screenHeight: number
): number | undefined {
  let lowest: number | undefined
  for (const node of nodes) {
    const b = node.bounds
    if (b == null || BAR.test(node.id ?? '')) continue
    if (b.height <= 0 || b.height >= screenHeight / 2) continue
    const bottom = b.y + b.height
    if (bottom > nav + 1) continue
    if (lowest == null || bottom > lowest) lowest = bottom
  }
  return lowest
}

/** What a page's end measures: its last card, the bar, and the gap between. */
export interface EndFacts {
  lastBottom?: number
  barTop: number
  /** Device units per point: the capsule's, else `fallbackScale`. */
  scale: number
  /** Points from the last card's bottom to the bar's top. */
  gap?: number
}

export function endFacts(
  nodes: HierarchyNode[],
  screenHeight: number,
  fallbackScale: number
): EndFacts {
  const barTop = navTop(nodes, screenHeight)
  const scale = barScale(nodes) ?? fallbackScale
  const lastBottom = lastCardBottom(nodes, barTop, screenHeight)
  return {
    lastBottom,
    barTop,
    scale,
    gap: lastBottom == null ? undefined : (barTop - lastBottom) / scale
  }
}

/** Whether two reads of a page put every node in the same place. */
export function sameEnd(a: HierarchyNode[], b: HierarchyNode[]): boolean {
  const places = (nodes: HierarchyNode[]): string =>
    JSON.stringify(
      nodes.map(n => [n.id, n.text, n.bounds?.y, n.bounds?.height])
    )
  return places(a) === places(b)
}

/** One card margin, in points: the gap a page keeps over the full bar. */
export const END_GAP = 16
/** How much lower iOS draws its compact bar's top than its full one's. */
const COMPACT_DROP = 10

/**
 * The gap, in points, a page's end shows over the bar its tree reports. The
 * page clears the full bar; iOS's compact bar, narrower than three quarters
 * of the screen, stands ten points lower, so the gap reads that much more.
 * Android's capsule node keeps its full size whatever it draws.
 */
export function expectedGap(
  nodes: HierarchyNode[],
  screenWidth: number
): number {
  const bar = nodes.find(n => n.id === 'Tab Bar')?.bounds
  const compact = bar != null && bar.width < screenWidth * 0.75
  return END_GAP + (compact ? COMPACT_DROP : 0)
}
