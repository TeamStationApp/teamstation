import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { placeOffered, setTrajectory } from '../../../rigs/fieldPointer'
import {
  labelled,
  withField
} from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * Bunt in Play offers its own outcomes (no Home Run, no Swing in Play
 * outcomes, no Fielder's Choice). A bunt single or a bunt ground out is
 * fielded and finished on the field, the next batter comes up, and Undo
 * takes the play back.
 */
async function bunt(
  ctx: HarnessContext,
  outcome: 'Single' | 'Ground Out'
): Promise<void> {
  await withField(ctx, { size: { width: 1200, height: 900 } }, async f => {
    await f.click('Bunt in Play')
    await ctx.checkpoint(
      'bunt-outcomes',
      {
        readBack: async () => {
          expect(await f.has(labelled('Home Run')), 'Home Run').equals(false)
          expect(
            await f.has(labelled('Swing in Play outcomes')),
            'Swing in Play outcomes'
          ).equals(false)
          expect(
            await f.has(labelled("Fielder's Choice")),
            "Fielder's Choice"
          ).equals(false)
        }
      },
      f.session.m
    )
    if (outcome === 'Ground Out') await f.click('Batter Out')
    await f.click(outcome)
    await f.shown(labelled(`Undo Bunt: ${outcome}`))
    await placeOffered(f.field)
    await setTrajectory(f.field)
    if (outcome === 'Ground Out') {
      await f.shown('[aria-label^="Tap or drag the next defender"]')
      await placeOffered(f.field, 1)
      await f.click('Finish defensive play')
    } else await f.click('Finish at-bat')
    await f.ready()
    await f.shown('[aria-label*="Batter Player 2"]')
    await f.press('[aria-label^="Undo "]', 'Undo')
    await f.shot(`bunt-${outcome.replace(' ', '-')}`)
    await ctx.checkpoint('undone', {}, f.session.m)
  })
}

export default defineHarness({
  id: 'scoring/bunt-outcomes/menus-and-undo',
  title: 'A bunt single or ground out has its own menu and undoes',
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
    single: async ctx => {
      await bunt(ctx, 'Single')
    },
    'ground-out': async ctx => {
      await bunt(ctx, 'Ground Out')
    }
  }
})
