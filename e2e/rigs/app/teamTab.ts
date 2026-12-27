import {
  type Bounds,
  centre,
  flatten,
  type HierarchyNode,
  inside,
  label
} from '../people/pinnedHeadLogic'
import { pause } from '../people/pinnedHeadPhone'
import { readHierarchy } from './glassGrowth'

/** The team page's section strip, as `TeamScreen` labels its `PillTabs`. */
export const TEAM_SECTIONS = 'Team sections'

/**
 * The box of the strip's `tab` on a team page: the node of that name within
 * the 'Team sections' strip, the largest if several. A bare text match is not
 * enough: the hero's kind pill reads 'Team' too, and the bottom bar has a
 * Schedule and a Videos. The strip is on screen whether the page is scrolled
 * to the top or its band is pinned, so this holds in both.
 */
export function teamTabBox(
  nodes: HierarchyNode[],
  tab = 'Team'
): Bounds | undefined {
  const strip = nodes.find(n => label(n) === TEAM_SECTIONS && n.bounds != null)
  if (strip == null) return undefined
  return nodes
    .filter(
      n =>
        label(n) === tab &&
        n.bounds != null &&
        n.bounds.width > 0 &&
        inside(strip.bounds!, n.bounds)
    )
    .map(n => n.bounds!)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0]
}

/** What tapping a team page's tab asks of the attached phone. */
export interface TeamTabPhone {
  hierarchy: () => Promise<unknown>
  tapOn: (selector: { point: string }) => Promise<unknown>
}

/**
 * Taps `tab` ('Team' unless named) in the open team page's section strip,
 * waiting up to `waitMs` for the strip to show it. Throws when it never does.
 */
export async function tapTeamTab(
  phone: TeamTabPhone,
  tab = 'Team',
  { waitMs = 30000, everyMs = 500 } = {}
): Promise<void> {
  const until = Date.now() + waitMs
  for (;;) {
    const box = teamTabBox(
      flatten(await readHierarchy<HierarchyNode>(phone)),
      tab
    )
    if (box != null) {
      await phone.tapOn({ point: centre(box) })
      return
    }
    if (Date.now() >= until)
      throw new Error(`No ${tab} tab in the team page's '${TEAM_SECTIONS}'`)
    await pause(everyMs)
  }
}
