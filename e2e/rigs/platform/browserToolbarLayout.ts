import { BlockedError } from '../../core/result'

/**
 * A phone browser's toolbar layout: Safari's Tabs setting (Compact, Bottom,
 * Top) or Chrome's Address bar setting on Android (Top, Bottom).
 */
export type ToolbarLayout = 'compact' | 'bottom' | 'top'

/** The layouts each phone browser offers, in the order a spec runs them. */
export const TOOLBAR_LAYOUTS: Record<'ios' | 'android', ToolbarLayout[]> = {
  ios: ['compact', 'bottom', 'top'],
  android: ['bottom']
}

/**
 * The browser's address field, which shows the stack's address (a different
 * pool stack each run): left out of a golden of a page in a phone browser.
 */
export const ADDRESS_BAR_MASK: Array<Record<string, unknown>> = [
  { id: '.*url_bar' },
  { id: 'TabBarItemTitle' },
  { id: 'URL' }
]

/**
 * The address-bar masks for the screen `m` shows now: only those whose
 * element is drawn, since a mask names an element that must be on screen,
 * and a folded toolbar or the other platform's browser draws none.
 */
export async function addressBarMask(
  m: any
): Promise<Array<Record<string, unknown>>> {
  const ids = nodesOf((await m.hierarchy()) as LayoutNode)
    .map(node => node.id)
    .filter((id): id is string => typeof id === 'string' && id !== '')
  return ADDRESS_BAR_MASK.filter(mask => {
    const whole = new RegExp(`^(?:${String(mask.id)})$`)
    return ids.some(id => whole.test(id))
  })
}

/** A view hierarchy node as maestro-d reports it on either platform. */
export interface LayoutNode {
  text?: string
  id?: string
  type?: string
  value?: unknown
  checked?: unknown
  selected?: unknown
  attributes?: Record<string, unknown>
  children?: LayoutNode[]
}

/** The label each platform's setting shows for a layout. */
function labelOf(platform: 'ios' | 'android', layout: ToolbarLayout): RegExp {
  const word = layout[0].toUpperCase() + layout.slice(1)
  return platform === 'ios'
    ? new RegExp(`^${word}$`)
    : new RegExp(`^${word}( address bar)?$`, 'i')
}

function nodesOf(root: LayoutNode | LayoutNode[] | undefined): LayoutNode[] {
  if (root == null) return []
  if (Array.isArray(root)) return root.flatMap(nodesOf)
  return [root, ...nodesOf(root.children)]
}

function saysOf(node: LayoutNode): string[] {
  const attributes = node.attributes ?? {}
  return [
    node.text,
    node.id,
    attributes.text,
    attributes.label,
    attributes['content-desc'],
    attributes.accessibilityText
  ].filter((say): say is string => typeof say === 'string' && say !== '')
}

const ON = new Set<unknown>([true, 'true', '1', 'On', 'Selected', 'selected'])

function isOn(node: LayoutNode): boolean {
  const attributes = node.attributes ?? {}
  return [
    node.checked,
    node.selected,
    node.value,
    attributes.checked,
    attributes.selected,
    attributes.value
  ].some(value => ON.has(value))
}

/**
 * Which of `layouts` the settings screen shows as chosen: the option whose
 * label node, or a node under it, is checked or selected. Undefined when
 * none or more than one reads as chosen, so a screen the rig cannot read
 * is never taken for a layout.
 */
export function chosenLayout(
  root: LayoutNode | LayoutNode[] | undefined,
  platform: 'ios' | 'android',
  layouts: ToolbarLayout[]
): ToolbarLayout | undefined {
  const nodes = nodesOf(root)
  const chosen = layouts.filter(layout => {
    const label = labelOf(platform, layout)
    return nodes.some(
      node =>
        saysOf(node).some(say => label.test(say)) &&
        (isOn(node) || nodesOf(node.children).some(isOn))
    )
  })
  return chosen.length === 1 ? chosen[0] : undefined
}

const visible = async (
  m: any,
  text: string,
  timeout = 1500
): Promise<boolean> =>
  await m.assertVisible({ text, timeout }).then(
    () => true,
    () => false
  )

/** Settings > Apps > Safari, scrolled to its Tabs layouts. */
async function openSafariTabs(m: any): Promise<void> {
  await m.launchApp({ appId: 'com.apple.Preferences', stopApp: true })
  await m.scrollUntilVisible({
    element: { text: 'Apps' },
    direction: 'DOWN',
    timeout: 15000
  })
  await m.tapOn({ text: 'Apps' })
  await m.scrollUntilVisible({
    element: { text: 'Safari' },
    direction: 'DOWN',
    timeout: 20000
  })
  await m.tapOn({ text: 'Safari' })
  await m.scrollUntilVisible({
    element: { text: 'Compact' },
    direction: 'DOWN',
    timeout: 15000
  })
}

/** Chrome's menu > Settings > Address bar. */
async function openChromeAddressBar(m: any): Promise<void> {
  await m.launchApp({ appId: 'com.android.chrome', stopApp: false })
  await m.tapOn({ id: '.*menu_button', timeout: 10000 })
  await m.tapOn({ text: 'Settings' })
  const found: boolean = await m
    .scrollUntilVisible({
      element: { text: 'Address bar' },
      direction: 'DOWN',
      timeout: 15000
    })
    .then(
      () => true,
      () => false
    )
  if (!found)
    throw new BlockedError(
      'this phone’s Chrome has no Address bar setting, so its toolbar cannot be put at the bottom'
    )
  await m.tapOn({ text: 'Address bar' })
  if (!(await visible(m, '(?i)(Top|Bottom)( address bar)?', 10000)))
    throw new BlockedError(
      'this phone’s Chrome shows no Top or Bottom choice under Address bar'
    )
}

async function readChosen(
  m: any,
  platform: 'ios' | 'android'
): Promise<ToolbarLayout> {
  const layouts: ToolbarLayout[] =
    platform === 'ios' ? ['compact', 'bottom', 'top'] : ['top', 'bottom']
  const chosen = chosenLayout(
    (await m.hierarchy()) as LayoutNode,
    platform,
    layouts
  )
  if (chosen == null)
    throw new Error(
      `could not read which toolbar layout the ${platform === 'ios' ? 'Safari Tabs' : 'Chrome Address bar'} setting has chosen`
    )
  return chosen
}

/**
 * Sets the phone browser's toolbar layout through the system and browser
 * settings, reading the chosen option before and after the tap. Returns the
 * layout the phone was in (`found`), which the caller restores in a
 * `finally` with the same call, and the layout read back (`now`), which keys
 * the caller's readings. Leaves the settings screen open: the caller
 * launches the browser again.
 */
export async function setToolbarLayout(
  m: any,
  platform: 'ios' | 'android',
  layout: ToolbarLayout
): Promise<{ found: ToolbarLayout; now: ToolbarLayout }> {
  if (platform === 'android' && layout === 'compact')
    throw new Error('Chrome on Android has no compact toolbar layout')
  if (platform === 'ios') await openSafariTabs(m)
  else await openChromeAddressBar(m)
  const found = await readChosen(m, platform)
  if (found !== layout) {
    const word = layout[0].toUpperCase() + layout.slice(1)
    await m.tapOn({
      text: platform === 'ios' ? word : `(?i)${word}( address bar)?`
    })
    await new Promise(resolve => setTimeout(resolve, 800))
  }
  const now = await readChosen(m, platform)
  if (now !== layout)
    throw new Error(
      `the browser toolbar layout reads ${now} after choosing ${layout}`
    )
  return { found, now }
}
