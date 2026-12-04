/**
 * The app's tab bar by tab id, as a test taps and checks it: moved from
 * src/test/navTab.e2e.ts with the legacy suite's end.
 */
import {
  type NavTabId,
  navTabId
} from '../../../src/app/components/tabBarModel'

export { navTabId }

export function navTabCss(id: NavTabId): string {
  return `[data-testid="${navTabId(id)}"]`
}

interface TabDevice {
  tapOn: (selector: { id: string }) => Promise<unknown>
  assertVisible: (selector: {
    id: string
    selected: boolean
    timeout: number
  }) => Promise<unknown>
}

export async function navTabSelected(
  device: Pick<TabDevice, 'assertVisible'>,
  id: NavTabId
): Promise<void> {
  await device.assertVisible({
    id: navTabId(id),
    selected: true,
    timeout: 15000
  })
}

export async function navTab(device: TabDevice, id: NavTabId): Promise<void> {
  await device.tapOn({ id: navTabId(id) })
  await navTabSelected(device, id)
}
