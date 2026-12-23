import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import type { MaestroDevice } from '../../core/maestro'
import { frames, recordScreen, videoSize } from '../../core/video'
import { type Box, boxOf, flatten } from './keyboardDock'
import type { openTabBar } from './tabBar'
import { compactSnapCrop, homeGlyphCenters } from './tabBarLogic'

type Handset = Awaited<ReturnType<typeof openTabBar>>

/** Any phone session: the tab bar's handset, or the chat rigs' device. */
interface MotionPhone {
  assertVisible: (options: Record<string, unknown>) => Promise<unknown>
  hideKeyboard: () => Promise<unknown>
  hierarchy: () => Promise<any>
  inputText: (options: { text: string }) => Promise<unknown>
  launchApp: (options: { appId: string; stopApp?: boolean }) => Promise<unknown>
  scrollUntilVisible: (options: Record<string, unknown>) => Promise<unknown>
  tapOn: (options: Record<string, unknown>) => Promise<unknown>
}

/** What Android calls it: stock Android's name, then a Galaxy's. */
const ANDROID_LABEL = '^(Remove animations|Reduce animations)$'

interface MotionSwitch {
  on: boolean
  point: string
}

/**
 * The phone's own switch, in its Settings, read before it is changed. The
 * driver has no command for it.
 */
async function motionSwitch(
  handset: MotionPhone,
  platform: 'ios' | 'android'
): Promise<MotionSwitch> {
  return platform === 'ios'
    ? await iosMotionSwitch(handset)
    : await androidMotionSwitch(handset)
}

async function readSwitch(
  handset: MotionPhone,
  platform: 'ios' | 'android'
): Promise<MotionSwitch> {
  return platform === 'ios'
    ? await readMotionSwitch(handset)
    : await readAndroidSwitch(handset)
}

/** Found through Settings' own search, since makers file it differently. */
async function androidMotionSwitch(
  handset: MotionPhone
): Promise<MotionSwitch> {
  await handset.launchApp({ appId: 'com.android.settings' })
  const row = { text: ANDROID_LABEL }
  const visible = async (timeout: number): Promise<boolean> =>
    await handset.assertVisible({ ...row, timeout }).then(
      () => true,
      () => false
    )
  if (!(await visible(800))) {
    await handset.tapOn({ text: '^Search( Settings| settings)?$' })
    await handset.inputText({ text: 'animations' })
    await handset.hideKeyboard()
    assert(await visible(10000), 'Settings must find Remove animations')
  }
  // The search result opens the page that holds the switch.
  if ((await androidSwitchNode(handset)) == null) {
    await handset.tapOn(row)
    await handset.assertVisible({ ...row, timeout: 10000 })
  }
  return await readAndroidSwitch(handset)
}

interface SwitchNode {
  type?: string
  text?: string
  checked?: boolean
  bounds?: Box
}

/** The switch on the labelled row: the one level with its words. */
async function androidSwitchNode(
  handset: MotionPhone
): Promise<SwitchNode | undefined> {
  const nodes = flatten(await handset.hierarchy()) as SwitchNode[]
  const label = boxOf(
    nodes.find(node => new RegExp(ANDROID_LABEL).test(node.text ?? ''))
  )
  if (label == null) return undefined
  const middle = label.y + label.height / 2
  return nodes.find(node => {
    const box = boxOf(node)
    return (
      node.type?.endsWith('Switch') === true &&
      box != null &&
      Math.abs(box.y + box.height / 2 - middle) < box.height
    )
  })
}

async function readAndroidSwitch(handset: MotionPhone): Promise<MotionSwitch> {
  const node = await androidSwitchNode(handset)
  const box = boxOf(node)
  assert(
    box != null && typeof node?.checked === 'boolean',
    'read the Remove animations switch'
  )
  return { on: node.checked, point: centreOf(box) }
}

const centreOf = (box: Box): string =>
  Math.round(box.x + box.width / 2) + ',' + Math.round(box.y + box.height / 2)

/** Open the real iOS preference and read its switch before changing it. */
async function iosMotionSwitch(handset: MotionPhone): Promise<MotionSwitch> {
  await handset.launchApp({ appId: 'com.apple.Preferences' })
  const visible = async (text: string): Promise<boolean> =>
    await handset.assertVisible({ text, timeout: 800 }).then(
      () => true,
      () => false
    )
  if (!(await visible('Reduce Motion'))) {
    if (!(await visible('Motion'))) {
      await handset.scrollUntilVisible({
        element: { text: 'Accessibility' },
        direction: 'DOWN',
        timeout: 10000
      })
      await handset.tapOn({ text: 'Accessibility' })
    }
    await handset.scrollUntilVisible({
      element: { text: 'Motion' },
      direction: 'DOWN',
      timeout: 10000
    })
    await handset.tapOn({ text: 'Motion' })
  }
  await handset.assertVisible({ text: 'Reduce Motion' })
  return await readMotionSwitch(handset)
}

async function readMotionSwitch(handset: MotionPhone): Promise<MotionSwitch> {
  const row = flatten(await handset.hierarchy()).find(
    node =>
      node.type?.endsWith('Switch') === true && node.text === 'Reduce Motion'
  )
  const toggle = row?.children?.find(
    node => node.type?.endsWith('Switch') === true
  )
  const checked = row != null && 'checked' in row ? row.checked : undefined
  const raw = row != null && 'value' in row ? row.value : undefined
  const value =
    typeof checked === 'boolean'
      ? checked
      : typeof raw === 'string'
        ? raw
        : toggle?.text
  const box = boxOf(toggle)
  assert(
    box != null && ['0', '1', 'On', 'Off', true, false].includes(value ?? ''),
    'read the Reduce Motion switch'
  )
  return {
    on: value === true || value === '1' || value === 'On',
    point: centreOf(box)
  }
}

/**
 * Runs `action` with the phone's own Reduce Motion on (Remove animations on
 * Android), and puts the switch back however it ends. The app is brought
 * back to the front each time, not launched afresh.
 */
export async function withReduceMotion(
  device: MotionPhone | MaestroDevice,
  appId: string,
  action: () => Promise<void>,
  platform: 'ios' | 'android' = 'ios'
): Promise<void> {
  const handset = device as MotionPhone
  const original = await motionSwitch(handset, platform)
  try {
    if (!original.on) await handset.tapOn({ point: original.point })
    assert.equal((await readSwitch(handset, platform)).on, true)
    await handset.launchApp({ appId, stopApp: false })
    await action()
  } finally {
    const current = await motionSwitch(handset, platform)
    if (current.on !== original.on)
      await handset.tapOn({ point: current.point })
    assert.equal((await readSwitch(handset, platform)).on, original.on)
    await handset.launchApp({ appId, stopApp: false })
  }
}

/**
 * Records the screen through maestro-d around `gesture`, capturing the first
 * change as well as the resting frames on either side, and answers the
 * recording and the compact Home frame the gesture ended on.
 */
export async function recordCompact(
  handset: Handset,
  runDir: string,
  gesture: () => Promise<Box>
): Promise<{ file: string; compact: Box }> {
  let compact: Box | undefined
  const { file } = await recordScreen(
    handset,
    runDir,
    'reduce-motion-compact',
    async () => {
      await delay(650)
      compact = await gesture()
      await delay(350)
    }
  )
  assert(compact != null, 'the gesture answered the compact Home frame')
  return { file, compact }
}

/**
 * The selected Home glyph's centre in each frame of `file`, read with
 * `video.frames` across the band from the expanded slot to the compact one.
 */
export async function compactSnapCenters(
  file: string,
  window: Box,
  full: Box,
  compact: Box
): Promise<number[]> {
  const { crop, scale } = compactSnapCrop(
    window,
    full,
    compact,
    videoSize(file).width
  )
  return homeGlyphCenters(await frames(file, crop), crop, scale, window)
}
