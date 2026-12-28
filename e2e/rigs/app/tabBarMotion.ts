import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import { frames, recordScreen, videoSize } from '../../core/video'
import { type Box, boxOf, flatten } from './keyboardDock'
import type { openTabBar } from './tabBar'
import { compactSnapCrop, homeGlyphCenters } from './tabBarLogic'

type Handset = Awaited<ReturnType<typeof openTabBar>>

/** What `openAccessibility` needs of a phone. */
type SettingsPhone = Pick<Handset, 'hierarchy' | 'scrollUntilVisible' | 'tapOn'>

/**
 * Opens Accessibility from wherever Settings was left: iOS brings it back on
 * the page last used, so its Back is tapped until the main list shows. That
 * list may be scrolled past the row, so it is looked for both ways.
 */
export async function openAccessibility(
  handset: SettingsPhone,
  settle = 700
): Promise<void> {
  for (let page = 0; page < 6; page++) {
    const back = boxOf(
      flatten(await handset.hierarchy()).find(node => node.id === 'BackButton')
    )
    if (back == null) break
    await handset.tapOn({
      point: `${Math.round(back.x + back.width / 2)},${Math.round(back.y + back.height / 2)}`
    })
    await delay(settle)
  }
  const look = async (direction: 'DOWN' | 'UP'): Promise<void> => {
    await handset.scrollUntilVisible({
      element: { text: 'Accessibility' },
      direction,
      timeout: 10000
    })
  }
  await look('DOWN').catch(async () => {
    await look('UP')
  })
  await handset.tapOn({ text: 'Accessibility' })
}

/** Open the real iOS preference and read its switch before changing it. */
async function motionSwitch(
  handset: Handset
): Promise<{ on: boolean; point: string }> {
  await handset.launchApp({ appId: 'com.apple.Preferences' })
  const visible = async (text: string): Promise<boolean> =>
    await handset.assertVisible({ text, timeout: 800 }).then(
      () => true,
      () => false
    )
  if (!(await visible('Reduce Motion'))) {
    if (!(await visible('Motion'))) await openAccessibility(handset)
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

async function readMotionSwitch(
  handset: Handset
): Promise<{ on: boolean; point: string }> {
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
    point:
      Math.round(box.x + box.width / 2) +
      ',' +
      Math.round(box.y + box.height / 2)
  }
}

export async function withReduceMotion(
  handset: Handset,
  appId: string,
  action: () => Promise<void>
): Promise<void> {
  const original = await motionSwitch(handset)
  try {
    if (!original.on) await handset.tapOn({ point: original.point })
    assert.equal((await readMotionSwitch(handset)).on, true)
    await handset.launchApp({ appId, stopApp: false })
    await action()
  } finally {
    const current = await motionSwitch(handset)
    if (current.on !== original.on)
      await handset.tapOn({ point: current.point })
    assert.equal((await readMotionSwitch(handset)).on, original.on)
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
