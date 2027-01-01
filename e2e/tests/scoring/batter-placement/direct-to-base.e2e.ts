import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  labelHolding,
  labelled,
  present,
  shown,
  waitReady,
  withFieldGame
} from '../../../rigs/scoring/port/batter-and-runners'

/**
 * More's Put Batter on Base puts the batter straight on the base chosen,
 * with no placement to confirm and no at-bat to finish: the next batter
 * comes up, and More stops offering the placement while the batter holds
 * the base. Before a pitch More offers no wild pitch or passed ball.
 * Undo takes the batter back to the plate, and the page writes nothing
 * but saves.
 */
async function placed(
  ctx: HarnessContext,
  base: 'First' | 'Second' | 'Third'
): Promise<void> {
  const open = { observeNetwork: true }
  await withFieldGame(ctx, open, async ({ scorer, page, m, unexpected }) => {
    await scorer.click('More')
    await shown(page, labelled('Put Batter on Base'))
    await ctx.checkpoint(
      'no-wild-pitch-before-a-pitch',
      {
        readBack: async () => {
          expect(await present(page, labelled('Wild Pitch'))).equals(false)
          expect(await present(page, labelled('Passed Ball'))).equals(false)
        }
      },
      m
    )
    await scorer.click('Put Batter on Base')
    await scorer.click(base)
    await page.waitForSelector(labelled('Batter base'), { hidden: true })
    await ctx.checkpoint(
      `on-${base.toLowerCase()}-without-confirming`,
      {
        readBack: async () => {
          expect(await present(page, labelled('Confirm Placements'))).equals(
            false
          )
          expect(await present(page, labelled('Batter base'))).equals(false)
        }
      },
      m
    )
    await waitReady(page)
    await shown(page, labelHolding('Batter Player 2'))
    await ctx.checkpoint(
      'next-batter-up',
      {
        readBack: async () => {
          expect(await present(page, labelled('Finish at-bat'))).equals(false)
        }
      },
      m
    )
    await scorer.click('More')
    await shown(page, labelled('Dismiss More'))
    await ctx.checkpoint(
      'placement-hidden-while-occupied',
      {
        readBack: async () => {
          expect(await present(page, labelled('Put Batter on Base'))).equals(
            false
          )
        }
      },
      m
    )
    await scorer.click('Dismiss More')
    await scorer.click('Undo Put Batter on Base')
    await shown(page, labelHolding('Batter Jordan K'))
    await ctx.checkpoint(
      'batter-back-at-the-plate',
      {
        readBack: async () => {
          expect(await present(page, labelHolding('Batter Jordan K'))).equals(
            true
          )
          expect(await unexpected()).deep.equals([])
        }
      },
      m
    )
  })
}

export default defineHarness({
  id: 'scoring/batter-placement/direct-to-base',
  title:
    'Put Batter on Base places the batter directly and hides itself while he holds the base',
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    first: async ctx => {
      await placed(ctx, 'First')
    },
    second: async ctx => {
      await placed(ctx, 'Second')
    },
    third: async ctx => {
      await placed(ctx, 'Third')
    }
  }
})
