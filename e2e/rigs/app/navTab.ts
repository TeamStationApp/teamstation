/**
 * The app's bottom tab bar, by tab id: the test id each tab carries
 * (`tabBarModel`'s `navTabId`), a CSS selector for it on the web, and on a
 * phone a tap on a tab that waits until the tab reads as selected.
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
