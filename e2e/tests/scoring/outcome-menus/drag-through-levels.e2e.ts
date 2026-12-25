import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  labelled,
  withField
} from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * Swing in Play's and Bunt in Play's outcomes are chosen in one held drag
 * through both menu levels: up opens the outcomes, Batter Out opens its
 * own, leaving for Single closes them, coming back opens them again, and
 * letting go on Ball Caught records it and closes every menu.
 */
async function dragThrough(
  ctx: HarnessContext,
  kind: 'Swing' | 'Bunt',
  pointerKind: 'mouse' | 'touch'
): Promise<void> {
  const size = { width: 390, height: 844 }
  await withField(ctx, { size, touch: pointerKind === 'touch' }, async f => {
    await f.shown(labelled(`${kind} in Play`))
    const pointer = f.pointer(pointerKind)
    const trigger = await f.centre(`${kind} in Play`)
    await pointer.down(trigger)
    let held = true
    try {
      await pointer.move({ x: trigger.x, y: trigger.y - 25 })
      await f.shown('[aria-label="Batter Out"]')
      const parent = await f.centre('Batter Out')
      await pointer.move(parent)
      await f.shown('[aria-label="Ball Caught"]')
      await pointer.move(await f.centre('Single'))
      await f.gone('[aria-label="Ball Caught"]')
      await pointer.move(parent)
      await f.shown('[aria-label="Ball Caught"]')
      await pointer.move(await f.centre('Ball Caught'))
      held = false
      await pointer.up()
    } finally {
      if (held) await pointer.up()
    }
    await f.shown(
      labelled(`Undo ${kind === 'Bunt' ? 'Bunt: ' : ''}Ball Caught`)
    )
    await f.gone('[role="menu"]')
    await ctx.checkpoint(
      'ball-caught',
      {
        readBack: async () => {
          expect(await f.has('[role="menu"]'), 'a menu').equals(false)
        }
      },
      f.session.m
    )
  })
}

export default defineHarness({
  id: 'scoring/outcome-menus/drag-through-levels',
  title: 'A held drag chooses a swing or bunt outcome through both menu levels',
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'swing-mouse': async ctx => {
      await dragThrough(ctx, 'Swing', 'mouse')
    },
    'swing-touch': async ctx => {
      await dragThrough(ctx, 'Swing', 'touch')
    },
    'bunt-mouse': async ctx => {
      await dragThrough(ctx, 'Bunt', 'mouse')
    },
    'bunt-touch': async ctx => {
      await dragThrough(ctx, 'Bunt', 'touch')
    }
  }
})
