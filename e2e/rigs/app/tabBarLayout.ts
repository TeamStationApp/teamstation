import assert from 'node:assert/strict'

import {
  NAV_HEIGHT,
  NAV_PILL_PAD,
  NAV_SIDE_INSET
} from '../../../src/app/components/navGeometry'
import {
  capsuleLabels,
  highlightWidth
} from '../../../src/app/components/tabBarModel'
import { resizeViewport } from '../../core/browserCdp'
import {
  defineHarness,
  type HarnessContext,
  type HarnessSpec
} from '../../core/spec'
import type { BrowserSession } from '../refinementsMaestro'
import { apiClient } from '../search/searchRig'
import { type Box, boxOf, flatten } from './keyboardDock'
import { openTabBar } from './tabBar'

/**
 * The phone tab-bar specs' shared contract. A simulator may stand in for the
 * phone: no scenario needs a camera, push, a GPU or a real keyboard, and
 * the bar the software keyboard and the screenshots read is drawn the same.
 */
export function phoneTabSpec(
  spec: Pick<
    HarnessSpec,
    'id' | 'title' | 'covers' | 'scenarios' | 'scenarioNeeds'
  >
): HarnessSpec {
  return defineHarness({
    kind: 'e2e',
    stack: 'isolated',
    fixtures: ['team-with-roster'],
    exclusive: false,
    surfaces: {
      'ios-app': {
        devices: [
          { role: 'device', needs: ['ios-phone'], simulator: 'allowed' }
        ]
      },
      'android-app': {
        devices: [
          { role: 'device', needs: ['android-phone'], simulator: 'allowed' }
        ]
      }
    },
    services: [],
    apps: ['teamstation-ios', 'teamstation-android'],
    secrets: [],
    costUsd: 0,
    minutes: 5,
    guards: [],
    faults: [],
    manual: false,
    sendsNoMail: true,
    ...spec
  })
}

export async function longHome(
  ctx: HarnessContext
): ReturnType<HarnessContext['attach']> {
  const { demoLocality } = await import('../../../src/test/groupFixtures')
  const world = await ctx.fixture('team-with-roster')
  const account = world.accounts.coach
  const client = await apiClient(ctx, account)
  for (let i = 0; i < 12; i++) {
    await client.createGroup({
      kind: 'team',
      name: 'Navigation team ' + i,
      locality: demoLocality,
      idempotencyKey: 'tab-' + world.nonce + '-' + i
    })
  }
  const handset = await openTabBar(ctx, { role: 'coach', world })
  await handset.assertVisible({ text: 'More teams', timeout: 16000 })
  await handset.tapOn({ text: 'More teams' })
  return handset
}

export async function windowBox(handset: any): Promise<Box> {
  const root = await handset.hierarchy()
  const frame = boxOf(root)
  if (frame != null && frame.width > 0 && frame.height > 0) return frame
  // Android can return an envelope with separate app and system-window roots.
  const frames = flatten(root)
    .map(boxOf)
    .filter(box => box != null)
  assert(frames.length > 0, 'The device hierarchy contains no window bounds')
  return {
    x: 0,
    y: 0,
    width: Math.max(...frames.map(b => b.x + b.width)),
    height: Math.max(...frames.map(b => b.y + b.height))
  }
}

export async function controlBox(handset: any, id: string): Promise<Box> {
  const node = flatten(await handset.hierarchy()).find(node => node.id === id)
  const box = boxOf(node)
  assert(
    box != null && box.width > 0 && box.height > 0,
    'Expected visible control ' + id
  )
  return box
}

/** Measure the actual glyphs, including the curved filled surfaces at their height. */
export async function verifyWebTabLabels(
  page: BrowserSession['page']
): Promise<void> {
  const viewport = page.viewport()
  assert(viewport != null)
  // Device metrics only: the caller's touch emulation, and the pointer it
  // implies, stay as they are (see resizeViewport).
  const metrics = {
    height: viewport.height,
    deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
    mobile: viewport.isMobile ?? false
  }
  try {
    for (const width of [393, 320, 280]) {
      await resizeViewport(page, { ...metrics, width })
      await page.evaluate(async () => {
        await document.fonts.ready
      })
      // UIKit's highlight width, or the equal slot once labels take a row.
      const shell = width - 2 * NAV_SIDE_INSET
      const highlight = capsuleLabels(shell, NAV_HEIGHT - 2 * NAV_PILL_PAD, 1)
        .separate
        ? shell / 5 - 2 * NAV_PILL_PAD
        : highlightWidth(shell, 5, NAV_PILL_PAD)
      await page.waitForFunction(
        (platterWidth, highlight) => {
          const surface = (id: string): DOMRect =>
            document
              .querySelector('[data-testid="' + id + '"]')!
              .getBoundingClientRect()
          const platter = surface('tab-bar-platter')
          if (Math.abs(platter.width - platterWidth) > 0.1) return false
          const pill = surface('tab-bar-pill')
          if (Math.abs(pill.width - highlight) > 0.6) return false
          const fits = (shell: DOMRect, text: DOMRect): boolean => {
            const radius = shell.height / 2
            const centre = shell.top + radius
            const y = Math.max(
              Math.abs(text.top - centre),
              Math.abs(text.bottom - centre)
            )
            if (y > radius) return false
            const inset = radius - Math.sqrt(radius ** 2 - y ** 2)
            return (
              text.left >= shell.left + inset &&
              text.right <= shell.right - inset
            )
          }
          const tabs = [
            ...document.querySelectorAll(
              '[data-testid="tab-bar-capsule"] [role="tab"]'
            )
          ]
          if (tabs.length !== 5) return false
          return tabs.every(tab => {
            const label = tab.lastElementChild as HTMLElement
            const range = document.createRange()
            range.selectNodeContents(label)
            const text = range.getBoundingClientRect()
            if (!fits(platter, text) || label.scrollWidth > label.clientWidth)
              return false
            if (tab.getAttribute('aria-selected') !== 'true') return true
            return text.top >= pill.bottom - 0.5 || fits(pill, text)
          })
        },
        {},
        shell,
        highlight
      )
    }
  } finally {
    await resizeViewport(page, { ...metrics, width: viewport.width })
  }
}
