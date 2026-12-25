import { barScale, type HierarchyNode, navTop } from '../people/pinnedHeadLogic'

/** The tab bar's own nodes: the capsule, its tabs, or iOS's tab bar. */
const BAR = /^(tab-|Tab Bar$)/

/**
 * The bottom of the page's last card on the screen: the lowest node that
 * ends at or over the bar's top `nav`, past the bar's own nodes and anything
 * as tall as half the screen (the page, its scroller, its column). A row may
 * bring an empty gap (`list-gap`) below its card: neither the gap nor a node
 * that ends with one is a card.
 */
export function lastCardBottom(
  nodes: HierarchyNode[],
  nav: number,
  screenHeight: number
): number | undefined {
  const gaps = nodes.flatMap(node =>
    node.id === 'list-gap' && node.bounds != null ? [node.bounds] : []
  )
  let lowest: number | undefined
  for (const node of nodes) {
    const b = node.bounds
    if (b == null || BAR.test(node.id ?? '')) continue
    if (b.height <= 0 || b.height >= screenHeight / 2) continue
    const bottom = b.y + b.height
    if (bottom > nav + 1) continue
    // A tree's bounds are whole units, so two equal ends may differ by one.
    const endsWithGap = gaps.some(
      gap => gap.y >= b.y && Math.abs(gap.y + gap.height - bottom) <= 1
    )
    if (endsWithGap) continue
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

/**
 * The heights, in points, of the gaps between the cards on screen, less the
 * topmost and the lowest: only those can the pinned pills or the screen's
 * edge cut, as Android cuts a node's bounds to what it draws. Fewer than two
 * left can't say whether the gaps are one size, so it refuses to judge.
 */
export function innerGaps(nodes: HierarchyNode[], scale: number): number[] {
  const gaps = nodes
    .filter(n => n.id === 'list-gap' && n.bounds != null)
    .map(n => n.bounds!)
    .sort((a, b) => a.y - b.y)
    .slice(1, -1)
    .map(gap => gap.height / scale)
  if (gaps.length < 2)
    throw new Error(
      `only ${gaps.length} whole gap(s) between cards on screen; two are needed to compare`
    )
  return gaps
}
