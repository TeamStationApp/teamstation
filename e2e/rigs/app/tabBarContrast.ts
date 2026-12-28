import assert from 'node:assert/strict'

import { tsBallpark } from '../../../src/app/theme/tsBallpark'
import { pageFor, REDUCED_TRANSPARENCY_GAP } from '../../core/masonGap'
import type { WebSession } from '../../core/spec'

// The phone bars' paint checks (navigationPaint and its assertions) are pure
// and live in tabBarLogic.ts; this file keeps the web driver.

/**
 * Chromium exposes its transparency preference and material styles on the
 * mounted page. Every read here follows the emulated preference, which Mason
 * cannot set yet (`REDUCED_TRANSPARENCY_GAP`).
 */
export async function verifyWebTransparency(
  web: Pick<WebSession, 'page'>
): Promise<void> {
  const page = pageFor(web, REDUCED_TRANSPARENCY_GAP)
  const session = await page.createCDPSession()
  const root = await page.waitForSelector('[data-testid="tab-bar-capsule"]')
  assert(root != null)
  try {
    for (const reduced of [true, false]) {
      await session.send('Emulation.setEmulatedMedia', {
        features: [
          {
            name: 'prefers-reduced-transparency',
            value: reduced ? 'reduce' : 'no-preference'
          }
        ]
      })
      await page.waitForFunction(
        (bar, reduced, colors) => {
          if (bar !== document.querySelector('[data-testid="tab-bar-capsule"]'))
            return false
          const surface = (id: string): CSSStyleDeclaration =>
            getComputedStyle(bar.querySelector('[data-testid="' + id + '"]')!)
          const color = (value: string): string => {
            const style = document.createElement('span').style
            style.color = value
            return style.color
          }
          const platter = surface('tab-bar-platter')
          const pill = surface('tab-bar-pill')
          const label = (id: string): string =>
            getComputedStyle(
              bar.querySelector('[data-testid="tab-' + id + '"]')!
                .lastElementChild!
            ).color
          const foreground =
            label('home') === color(colors.active) &&
            label('videos') ===
              color(reduced ? colors.opaqueInactive : colors.inactive)
          if (!foreground) return false
          // The highlight is a filled capsule with no outline in both modes.
          if (
            !['', '0px'].includes(pill.borderTopWidth) ||
            pill.backdropFilter !== 'none'
          )
            return false
          if (reduced)
            return (
              platter.backgroundColor === color(colors.platter) &&
              pill.backgroundColor === color(colors.pill) &&
              platter.backdropFilter === 'none'
            )
          return (
            platter.backdropFilter.includes('blur(') &&
            pill.backgroundColor === color(colors.selected)
          )
        },
        {},
        root,
        reduced,
        {
          active: tsBallpark.navTabActiveColor,
          inactive: tsBallpark.navTabInactiveColor,
          opaqueInactive: tsBallpark.navOpaqueInactiveColor,
          platter: tsBallpark.navOpaqueBackgroundColor,
          pill: tsBallpark.navOpaqueSelectedColor,
          selected: tsBallpark.navSelectedColor
        }
      )
    }
  } finally {
    await session.send('Emulation.setEmulatedMedia', { features: [] })
    await session.detach()
    await root.dispose()
  }
}
