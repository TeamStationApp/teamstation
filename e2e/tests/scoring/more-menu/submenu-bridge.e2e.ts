import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { menuSettled } from '../../../rigs/scoring/menuMotion'
import { withField } from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * More's submenu stays open while a held press crosses the bridge from Put
 * Batter on Base to its First, closes once the press leaves for the field,
 * and a release back on its parent chooses nothing: no menu stays and no
 * play is made, and More still opens on a tap.
 */
async function bridge(
  ctx: HarnessContext,
  kind: 'mouse' | 'touch'
): Promise<void> {
  const size = { width: 390, height: 844 }
  await withField(ctx, { size }, async f => {
    await f.shown('[aria-label="More"]')
    const pointer = f.pointer(kind)
    const trigger = await f.centre('More')
    await pointer.down(trigger)
    let held = true
    try {
      await pointer.move({ x: trigger.x, y: trigger.y - 20 })
      await f.shown('[aria-label="Put Batter on Base"]')
      // Each read once its panel has grown in.
      await menuSettled(f.page, '[aria-label="Put Batter on Base"]')
      const parent = await f.centre('Put Batter on Base')
      await pointer.move(parent)
      await f.shown('[aria-label="First"]')
      await menuSettled(f.page, '[aria-label="First"]')
      const first = await f.centre('First')
      // Across the bridge, between the parent and its submenu.
      await pointer.move({ x: 195, y: first.y })
      expect(await f.has('[aria-label="First"]'), 'First on the bridge').equals(
        true
      )
      await pointer.move(first)
      // Away over the field: the submenu closes.
      await pointer.move({ x: 350, y: 140 })
      await f.gone('[aria-label="First"]')
      expect(
        await f.has('[aria-label="First"]'),
        'First off the bridge'
      ).equals(false)
      await pointer.move(parent)
      held = false
      await pointer.up()
    } finally {
      if (held) await pointer.up()
    }
    await f.gone('[role="menu"]')
    await ctx.checkpoint(
      'released-on-parent',
      {
        readBack: async () => {
          expect(await f.has('[role="menu"]'), 'a menu').equals(false)
          expect(
            await f.has('[aria-label^="Undo Put Batter"]'),
            'a Put Batter play'
          ).equals(false)
        }
      },
      f.session.m
    )
    await f.click('More')
    await f.shown('[aria-label="Hit by Pitch"]')
  })
}

export default defineHarness({
  id: 'scoring/more-menu/submenu-bridge',
  title:
    "More's submenu survives the bridge to its items and closes when the press leaves",
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    mouse: async ctx => {
      await bridge(ctx, 'mouse')
    },
    touch: async ctx => {
      await bridge(ctx, 'touch')
    }
  }
})
