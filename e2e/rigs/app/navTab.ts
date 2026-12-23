/**
 * The app's bottom tab bar, by tab id: the test id each tab carries
 * (`tabBarModel`'s `navTabId`), a CSS selector for it on the web, and on a
 * phone a tap on a tab that waits until the tab is open.
 */
import {
  type NavTabId,
  navTabId
} from '../../../src/app/components/tabBarModel'
import type { Surface } from '../../core/spec'

export { navTabId }

export function navTabCss(id: NavTabId): string {
  return `[data-testid="${navTabId(id)}"]`
}

/** What a tab's open check waits for: the tab selected, or its root's text. */
type TabSelector =
  | { id: string; selected: boolean; timeout: number }
  | { text: string; timeout: number }

interface TabDevice {
  tapOn: (selector: { id: string }) => Promise<unknown>
  assertVisible: (selector: TabSelector) => Promise<unknown>
}

export async function navTabSelected(
  device: {
    assertVisible: (selector: {
      id: string
      selected: boolean
      timeout: number
    }) => Promise<unknown>
  },
  id: NavTabId
): Promise<void> {
  await device.assertVisible({
    id: navTabId(id),
    selected: true,
    timeout: 15000
  })
}

/**
 * What each tab's root page shows, for the cloud iPhone, which cannot read
 * selection: `Your Home` in Home's header, the Schedule's `Upcoming` pill.
 */
const TAB_ROOT: Partial<Record<NavTabId, string>> = {
  home: 'Your Home',
  schedule: 'Upcoming'
}

/**
 * Waits until tab `id` is open. On `ios-app` that is its root page showing
 * (`TAB_ROOT`): the cloud iPhone is driven through Appium, whose page source
 * carries no `selected` state, so the Home tab, open and drawn selected,
 * matched no `{ id: 'tab-home', selected: true }` (run 2026-12-03 03:35).
 * Elsewhere, and for a tab `TAB_ROOT` has no text for (`videos`, `search`,
 * `chat`, …), it is the tab reported selected; on the cloud iPhone that wait
 * may never resolve, so a new iOS caller adds its tab's root text to
 * `TAB_ROOT` first.
 */
export async function navTabOpen(
  device: Pick<TabDevice, 'assertVisible'>,
  id: NavTabId,
  surface?: Surface
): Promise<void> {
  const root = surface === 'ios-app' ? TAB_ROOT[id] : undefined
  if (root != null)
    await device.assertVisible({ text: `^${root}$`, timeout: 15000 })
  else await navTabSelected(device, id)
}

/** Taps tab `id`, then waits until it is open (`navTabOpen`). */
export async function navTab(
  device: TabDevice,
  id: NavTabId,
  surface?: Surface
): Promise<void> {
  await device.tapOn({ id: navTabId(id) })
  await navTabOpen(device, id, surface)
}
