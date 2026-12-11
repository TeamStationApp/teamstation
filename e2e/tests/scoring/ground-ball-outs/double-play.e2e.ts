import { defineHarness } from '../../../core/spec'
import {
  batterOutAtFirst,
  batterUp,
  groundOut,
  holdRunnerOut,
  nobodyNear,
  openGround,
  outsShown,
  overrideBases,
  picture,
  place,
  shown
} from '../../../rigs/scoring/port/ground-outs'

/**
 * A 6-4-3 double play on the web scoring screen in a phone-sized window:
 * the shortstop fields the ground ball, the second baseman puts the runner
 * from first out on second (held on the field and dropped on Out), and the
 * first baseman takes the batter at first. Two out, and nobody on base.
 */
export default defineHarness({
  id: 'scoring/ground-ball-outs/double-play',
  title:
    'A 6-4-3 ground out puts the runner out at second and the batter at first',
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
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'six-four-three': async ctx => {
      const g = await openGround(ctx)
      await overrideBases(g, [['First base', 'Player 7']])
      await groundOut(g)
      // The shortstop holds the ball, so the second baseman is fourth.
      await place(g, 4)
      await shown(
        g.page,
        '[aria-label^="Tap or drag the next defender, hold a runner to put him out on his base"]'
      )
      // The runner is the last player the field offers: held where he stands.
      await holdRunnerOut(g)
      await shown(
        g.page,
        '[aria-label^="Tap or drag the next defender, or hit Done"]'
      )
      // The second baseman still holds it, so the first baseman is third.
      await batterOutAtFirst(g)
      await batterUp(g, 2)
      await picture(g, 'ground-out-double-play')
      await ctx.checkpoint(
        'two-out-bases-empty',
        {
          readBack: async () => {
            await outsShown(g, 2)
            for (const base of [1, 2, 3]) await nobodyNear(g, base)
          }
        },
        g.m
      )
    }
  }
})
