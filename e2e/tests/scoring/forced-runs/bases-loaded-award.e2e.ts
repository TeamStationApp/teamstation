import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  labelHolding,
  labelled,
  LOADED,
  overrideBases,
  present,
  shown,
  waitReady,
  withFieldGame
} from '../../../rigs/scoring/port/batter-and-runners'

/**
 * With the bases loaded, an award that forces every runner up scores the
 * run from third by itself: the score reads Owls 1, and the screen asks
 * nothing (no at-bat to finish, no Safe at home to confirm). A walk, hit by
 * pitch, intentional walk or catcher's interference brings the next batter
 * up; a balk keeps the batter. Undo takes the run back off.
 */
async function forcedRun(ctx: HarnessContext, action: string): Promise<void> {
  await withFieldGame(ctx, {}, async ({ scorer, page, m }) => {
    await overrideBases({ scorer, page }, LOADED)
    if (action === 'Walk')
      for (let i = 0; i < 4; i++) {
        await scorer.click('Ball')
        await waitReady(page)
      }
    else {
      await scorer.click('More')
      await scorer.click(action)
      await waitReady(page)
    }
    const batter = action === 'Balk' ? 'Jordan K' : 'Player 2'
    await shown(page, labelHolding('Owls 1 · Hawks 0'), 30000)
    await shown(page, labelHolding(`Batter ${batter}`))
    await ctx.checkpoint(
      'run-scored-without-asking',
      {
        readBack: async () => {
          expect(await present(page, labelHolding('Owls 1 · Hawks 0'))).equals(
            true
          )
          expect(await present(page, labelHolding(`Batter ${batter}`))).equals(
            true
          )
          expect(await present(page, labelled('Finish at-bat'))).equals(false)
          expect(await present(page, labelled('Safe at home'))).equals(false)
        }
      },
      m
    )
    await scorer.click(`Undo ${action === 'Walk' ? 'Ball' : action}`)
    await shown(page, labelHolding('Owls 0 · Hawks 0'))
    await ctx.checkpoint(
      'run-undone',
      {
        readBack: async () => {
          expect(await present(page, labelHolding('Owls 0 · Hawks 0'))).equals(
            true
          )
        }
      },
      m
    )
  })
}

export default defineHarness({
  id: 'scoring/forced-runs/bases-loaded-award',
  title:
    'A bases-loaded award scores the forced run by itself, with no correction prompt',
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
    'hit-by-pitch': async ctx => {
      await forcedRun(ctx, 'Hit by Pitch')
    },
    'intentional-walk': async ctx => {
      await forcedRun(ctx, 'Intentional Walk')
    },
    'catchers-interference': async ctx => {
      await forcedRun(ctx, "Catcher's Interference")
    },
    walk: async ctx => {
      await forcedRun(ctx, 'Walk')
    },
    balk: async ctx => {
      await forcedRun(ctx, 'Balk')
    }
  }
})
