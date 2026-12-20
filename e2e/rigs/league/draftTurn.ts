import { expect } from 'chai'

import type { HarnessContext } from '../../core/spec'
import { flatten, type HierarchyNode, label } from '../people/pinnedHeadLogic'
import { until, type Web } from '../umpires/web'

/** A phone the runner leased, as a scenario attaches it. */
export type Phone = Awaited<ReturnType<HarnessContext['attach']>>

/**
 * The started draft's turn heading for pick `pick`: "Current pick · #N",
 * which reads "· Your turn" after it for the manager of the team on it.
 */
export function currentPick(pick: number): string {
  return '^Current pick · #' + pick + '( · Your turn)?$'
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Waits until the web board's turn heading reads "Current pick · #`pick`"
 * and the team row under it is `team`'s.
 */
export async function turnIs(
  web: Web,
  pick: number,
  team: string
): Promise<void> {
  await until(
    web,
    (pattern: string, name: string) => {
      const heading = new RegExp(pattern)
      const scene = document.querySelector('[data-scene-role="top"]')
      if (scene === null) return false
      const leaves = [...scene.querySelectorAll('div, span')].filter(
        n =>
          n.children.length === 0 &&
          heading.test(String(n.textContent).trim()) &&
          n.getBoundingClientRect().height > 0
      )
      if (leaves.length !== 1) return false
      const row = leaves[0].nextElementSibling
      if (row === null) return false
      return [...row.querySelectorAll('div, span')].some(
        n => n.children.length === 0 && String(n.textContent).trim() === name
      )
    },
    currentPick(pick),
    team
  )
}

/** Every node the phone draws, with a size. */
async function shownNodes(m: Phone): Promise<HierarchyNode[]> {
  return flatten((await m.hierarchy()) as HierarchyNode).filter(
    n => n.bounds != null && n.bounds.height > 0 && n.bounds.width > 0
  )
}

/**
 * The band of the screen a tap or a read may trust: below the header and
 * above the docked search field and the tab bar.
 */
function band(nodes: HierarchyNode[]): { top: number; bottom: number } {
  const height = Math.max(
    ...nodes.map(n => (n.bounds?.y ?? 0) + (n.bounds?.height ?? 0))
  )
  const dock = nodes.find(
    n => n.id?.endsWith('search-field-input') === true
  )?.bounds
  const tabs = nodes.find(
    n => n.id?.endsWith('tab-bar-capsule') === true
  )?.bounds
  return {
    top: height * 0.08,
    bottom: Math.min(dock?.y ?? height, tabs?.y ?? height, height * 0.94)
  }
}

/**
 * Scrolls from inside the content, then taps only when the full row clears
 * the search dock and tabs.
 */
export async function tapRow(m: Phone, pattern: string): Promise<void> {
  const target = new RegExp(pattern)
  for (let attempt = 0; attempt < 24; attempt++) {
    const nodes = await shownNodes(m)
    const { top, bottom } = band(nodes)
    const matches = nodes.filter(n => target.test(label(n)))
    const visible = matches.find(
      n => n.bounds!.y > top && n.bounds!.y + n.bounds!.height < bottom
    )
    if (visible?.bounds != null) {
      const b = visible.bounds
      await m.tapOn({
        point:
          Math.round(b.x + b.width / 2) + ',' + Math.round(b.y + b.height / 2)
      })
      return
    }
    const above = matches.some(n => n.bounds!.y < top)
    await m.swipe({
      start: above ? '45%, 35%' : '45%, 61%',
      end: above ? '45%, 59%' : '45%, 35%',
      duration: 360
    })
  }
  throw new Error(
    'Could not scroll the full draft control into view: ' + pattern
  )
}

/** What the trusted band shows, top to bottom, as labels and their places. */
async function frame(
  m: Phone,
  whole = false
): Promise<Array<{ text: string; y: number }>> {
  const nodes = await shownNodes(m)
  const { top, bottom } = whole
    ? { top: -Infinity, bottom: Infinity }
    : band(nodes)
  return nodes
    .filter(n => n.bounds!.y >= top && n.bounds!.y + n.bounds!.height <= bottom)
    .map(n => ({ text: label(n).trim(), y: n.bounds!.y }))
    .filter(n => n.text !== '')
    .sort((a, b) => a.y - b.y)
}

/**
 * Every label the draft page draws, top to bottom, each once where it first
 * shows: the page is swiped to its top, then read a screen at a time down
 * to its end.
 */
export async function pageLabels(m: Phone): Promise<string[]> {
  const same = (
    a: Array<{ text: string; y: number }>,
    b: Array<{ text: string; y: number }>
  ): boolean => JSON.stringify(a) === JSON.stringify(b)
  let shown = await frame(m)
  for (let i = 0; i < 16; i++) {
    await m.swipe({ start: '45%, 30%', end: '45%, 75%', duration: 320 })
    const next = await frame(m)
    if (same(next, shown)) break
    shown = next
  }
  const seen: string[] = []
  for (let page = 0; page < 30; page++) {
    for (const { text } of shown) if (!seen.includes(text)) seen.push(text)
    await m.swipe({ start: '45%, 68%', end: '45%, 40%', duration: 420 })
    const next = await frame(m)
    if (same(next, shown)) break
    shown = next
  }
  return seen
}

/**
 * Checks `labels` (from `pageLabels`) holds a label matching each of
 * `order`, in that order, and none matching `absent`.
 */
export function inOrder(
  labels: string[],
  order: string[],
  absent: string[] = []
): void {
  const at = order.map(pattern =>
    labels.findIndex(text => new RegExp(pattern).test(text))
  )
  for (const [i, pattern] of order.entries())
    expect(at[i], `"${pattern}" on the page: ${JSON.stringify(labels)}`).gte(0)
  for (let i = 1; i < at.length; i++)
    expect(
      at[i],
      `"${order[i]}" after "${order[i - 1]}": ${JSON.stringify(labels)}`
    ).gt(at[i - 1])
  for (const pattern of absent)
    expect(
      labels.filter(text => new RegExp(pattern).test(text)),
      `no "${pattern}" on the page`
    ).deep.eq([])
}

/**
 * Brings the started board's turn heading into view on the phone and checks
 * it reads "Current pick · #`pick`" with `team`'s row under it, before the
 * next turn's heading.
 */
export async function turnOnPhone(
  m: Phone,
  pick: number,
  team: string
): Promise<void> {
  const heading = new RegExp(currentPick(pick))
  // A team row reads its name, or on iOS its name and its line under it.
  const row = new RegExp('^' + escaped(team) + '(,.*)?$')
  await m.scrollUntilVisible({
    element: { text: currentPick(pick) },
    direction: 'UP',
    timeout: 20000
  })
  let last = ''
  for (let attempt = 0; attempt < 10; attempt++) {
    // The whole screen: scrolled up into view, the heading can sit under
    // the header's edge.
    const shown = await frame(m, true)
    const at = shown.findIndex(n => heading.test(n.text))
    if (at >= 0) {
      const after = shown.slice(at + 1)
      const end = after.findIndex(n =>
        /^(Next team: .*|Final pick)$/.test(n.text)
      )
      const between = end < 0 ? after : after.slice(0, end)
      if (between.some(n => row.test(n.text))) return
    }
    last = JSON.stringify(shown.map(n => n.text))
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw new Error(`No ${team} under "Current pick · #${pick}": ${last}`)
}
