import { readFileSync } from 'node:fs'

import {
  type Bounds,
  flatten,
  type HierarchyNode,
  label,
  unitsPerPoint
} from '../people/pinnedHeadLogic'
import { pause } from '../people/pinnedHeadPhone'
import { decodePng } from '../streaming/surfaces/regions'
import { readHierarchy } from './glassGrowth'
import { tabWithPill } from './tabPill'

/** What reading a strip asks of the attached phone. */
export interface PillPhone {
  hierarchy: () => Promise<unknown>
  platformInfo: () => Promise<unknown>
  takeScreenshot: (file: string) => Promise<unknown>
}

/**
 * The boxes of the strip's tabs among `names`, in that order. The bottom bar
 * holds Videos and Schedule too, so the first tab is the highest node of its
 * name. The others are those on its row: a team page's head has a Team badge
 * above the strip's Team.
 */
export function stripTabs(
  nodes: HierarchyNode[],
  names: string[]
): Array<{ name: string; box: Bounds }> {
  const tabs: Array<{ name: string; box: Bounds }> = []
  for (const name of names) {
    const box = nodes
      .filter(node => label(node) === name && node.bounds != null)
      .map(node => node.bounds!)
      .sort((a, b) => a.y - b.y)
      .find(({ y }) => tabs.length === 0 || Math.abs(y - tabs[0].box.y) < 2)
    if (box != null) tabs.push({ name, box })
  }
  return tabs
}

/** How long a page has to open, and to settle once its strip is there. */
export const STRIP_WAIT = { openMs: 30000, everyMs: 500, settleMs: 1500 }

/**
 * Waits until the strip with all of `names` is on screen. Name a tab the
 * bottom bar has none of: its Videos and Schedule stand on a row of their
 * own whatever page is open. Throws when the page never shows the strip,
 * which says nothing about its pill.
 */
export async function stripShows(
  phone: Pick<PillPhone, 'hierarchy'>,
  names: string[],
  { openMs, everyMs, settleMs } = STRIP_WAIT
): Promise<void> {
  const until = Date.now() + openMs
  for (;;) {
    const nodes = flatten(await readHierarchy<HierarchyNode>(phone))
    if (stripTabs(nodes, names).length === names.length) break
    if (Date.now() >= until)
      throw new Error(
        `no strip with ${names.join(', ')}: the page did not open`
      )
    await pause(everyMs)
  }
  await pause(settleMs)
}

/**
 * The tab, among `names`, that the strip on screen draws its pill behind,
 * read from a screenshot kept as `file`; undefined when it draws none.
 */
export async function pillBehind(
  phone: PillPhone,
  names: string[],
  file: string
): Promise<string | undefined> {
  const nodes = flatten(await readHierarchy<HierarchyNode>(phone))
  await phone.takeScreenshot(file)
  const info = (await phone.platformInfo().catch(() => ({}))) as {
    platform?: string
    screenWidth?: number
  }
  const width = info.screenWidth ?? nodes[0]?.bounds?.width ?? 0
  // Android gives its boxes in pixels.
  const android = String(info.platform ?? '').toLowerCase() === 'android'
  const unit = unitsPerPoint(!android, width)
  return tabWithPill(
    decodePng(readFileSync(file)),
    stripTabs(nodes, names).map(({ name, box }) => ({
      name,
      box: {
        x: box.x / unit,
        y: box.y / unit,
        width: box.width / unit,
        height: box.height / unit
      }
    })),
    width / unit
  )
}
