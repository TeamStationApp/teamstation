import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  homeRun,
  noHandleAtHome,
  onlyOffense,
  overrideBases,
  PHONE,
  playerId,
  runnerNearBase,
  scoreLine,
  withScoring
} from '../../../rigs/scoring/port/offline'

/**
 * A runner who scores leaves the field. After a home run, in the park or
 * over the fence, with the bases empty or loaded, only the next batter is
 * left on the offense: nobody stays beside home, and there is no handle
 * there to drag back.
 */

async function sendsEveryoneOff(
  ctx: HarnessContext,
  outside: boolean,
  loaded: boolean
): Promise<void> {
  await withScoring(
    ctx,
    { path: game => `/games/${game}/score`, size: PHONE },
    async s => {
      await s.shown('canvas[data-field-ready="true"]', 30000)
      if (loaded)
        await overrideBases(s, [
          ['First base', 'Player 6'],
          ['Second base', 'Player 7'],
          ['Third base', 'Player 8']
        ])
      await homeRun(s, outside)
      const runs = loaded ? 4 : 1
      await s.shown(scoreLine(runs))
      const field = s.field()
      // Only the next batter, Player 2, is left on the offense.
      const next = [playerId(s.world, 102)]
      await onlyOffense(field, next)
      if (!loaded && !outside) await s.shot('home-run-end-after')
      await noHandleAtHome(s, runs)
      await ctx.checkpoint('everyone-off', {
        readBack: async () => {
          await onlyOffense(field, next)
          expect(await runnerNearBase(field, 3), 'nobody on 3').equals(false)
          expect(await s.has(scoreLine(runs)), `Owls ${runs} · Hawks 0`).equals(
            true
          )
        }
      })
    }
  )
}

export default defineHarness({
  id: 'scoring/field-runners/home-run-clears-bases',
  title: 'After a home run every runner who scored leaves the field',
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
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'in-the-park-bases-empty': async ctx => {
      await sendsEveryoneOff(ctx, false, false)
    },
    'in-the-park-bases-loaded': async ctx => {
      await sendsEveryoneOff(ctx, false, true)
    },
    'over-the-fence-bases-empty': async ctx => {
      await sendsEveryoneOff(ctx, true, false)
    },
    'over-the-fence-bases-loaded': async ctx => {
      await sendsEveryoneOff(ctx, true, true)
    }
  }
})
