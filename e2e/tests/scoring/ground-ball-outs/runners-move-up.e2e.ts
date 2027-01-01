import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type Base,
  batterOutAtFirst,
  batterUp,
  correcting,
  dragRunner,
  fieldStill,
  type Ground,
  groundOut,
  nobodyNear,
  openGround,
  outsShown,
  overrideBases,
  picture,
  runnerSettlesNear,
  scoreShown,
  shown,
  staysNear,
  tapEither,
  waitReady,
  waitRunnerNear
} from '../../../rigs/scoring/port/ground-outs'

/**
 * A ground out sends every other runner up a base, on the web scoring
 * screen in a phone-sized window: a runner on first goes to second and can
 * be dragged back during the play's correction time; runners on first and
 * second go up together, and the lead runner may not be dragged back onto
 * the trailing runner's base; with the bases loaded the lead runner scores
 * once called safe; a bunt ground out moves the runner too; and with two
 * out the batter's out ends the half, moving nobody.
 */

async function from(
  ctx: HarnessContext,
  bases: Array<[Base, string]>
): Promise<Ground> {
  const g = await openGround(ctx)
  await overrideBases(g, bases)
  return g
}

export default defineHarness({
  id: 'scoring/ground-ball-outs/runners-move-up',
  title: 'A ground out moves the other runners up a base',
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
    'runner-on-first-drags-back': async ctx => {
      const g = await from(ctx, [['First base', 'Player 7']])
      await groundOut(g)
      await batterOutAtFirst(g)
      await correcting(g)
      await waitRunnerNear(g, 2)
      await ctx.checkpoint(
        'runner-up-to-second',
        {
          readBack: async () => {
            await outsShown(g, 1)
          }
        },
        g.m
      )
      await dragRunner(g, 2, 1)
      // The proving picture waits for the drag: the play's 5 s correction
      // time has no room for it before.
      await picture(g, 'ground-out-runner-on-first')
      await fieldStill(g)
      await ctx.checkpoint(
        'runner-dragged-back-to-first',
        {
          readBack: async () => {
            await waitRunnerNear(g, 1)
            await nobodyNear(g, 2)
          }
        },
        g.m
      )
      await tapEither(g, 'Finish at-bat')
      await batterUp(g, 2)
      await ctx.checkpoint(
        'runner-kept-on-first',
        {
          readBack: async () => {
            await staysNear(g, 1)
          }
        },
        g.m
      )
    },

    'trail-runner-back-lead-refused': async ctx => {
      const g = await from(ctx, [
        ['First base', 'Player 6'],
        ['Second base', 'Player 7']
      ])
      await groundOut(g)
      await batterOutAtFirst(g)
      await correcting(g)
      await ctx.checkpoint(
        'runners-up-to-second-and-third',
        {
          readBack: async () => {
            await waitRunnerNear(g, 3)
            await waitRunnerNear(g, 2)
          }
        },
        g.m
      )
      // Second is taken: the field offers the lead runner no way back, and
      // he stays on third.
      await dragRunner(g, 3, 2)
      // Read at once and checked after the next drag: the refused drag does
      // not restart the play's 5 s correction time, which has no room for a
      // checkpoint between the two drags.
      const leadKept = await runnerSettlesNear(g, 3)
      // The trailing runner goes back to first; the lead keeps third.
      await dragRunner(g, 2, 1)
      await ctx.checkpoint(
        'lead-runner-kept-on-third',
        {
          readBack: async () => {
            expect(
              leadKept,
              'the lead runner stood on third after the refused drag'
            ).equals(true)
          }
        },
        g.m
      )
      await fieldStill(g)
      await ctx.checkpoint(
        'trail-runner-back-to-first',
        {
          readBack: async () => {
            await waitRunnerNear(g, 1)
            await waitRunnerNear(g, 3)
            await nobodyNear(g, 2)
          }
        },
        g.m
      )
    },

    'bases-loaded-lead-scores': async ctx => {
      const g = await from(ctx, [
        ['First base', 'Player 6'],
        ['Second base', 'Player 7'],
        ['Third base', 'Player 8']
      ])
      await groundOut(g)
      await batterOutAtFirst(g)
      await shown(g.page, '[aria-label="Home plate decision for Player 8"]')
      await ctx.checkpoint(
        'run-not-counted-before-the-call',
        {
          readBack: async () => {
            await scoreShown(g, 0)
          }
        },
        g.m
      )
      await g.scorer.click('Safe')
      await ctx.checkpoint(
        'lead-runner-scores-others-move-up',
        {
          readBack: async () => {
            await scoreShown(g, 1)
            await waitRunnerNear(g, 2)
            await waitRunnerNear(g, 3)
            await outsShown(g, 1)
          }
        },
        g.m
      )
    },

    'bunt-moves-runner-up': async ctx => {
      const g = await from(ctx, [['First base', 'Player 7']])
      await groundOut(g, 'Bunt')
      await batterOutAtFirst(g)
      await ctx.checkpoint(
        'runner-up-to-second',
        {
          readBack: async () => {
            await waitRunnerNear(g, 2)
          }
        },
        g.m
      )
    },

    'two-outs-ends-half': async ctx => {
      const g = await from(ctx, [['First base', 'Player 7']])
      for (let i = 0; i < 6; i++) {
        await waitReady(g)
        await g.scorer.click('Swing and Miss')
      }
      await waitReady(g)
      await groundOut(g)
      await ctx.checkpoint(
        'nobody-moves-with-two-out',
        {
          readBack: async () => {
            await staysNear(g, 1)
            await nobodyNear(g, 2)
          }
        },
        g.m
      )
      await batterOutAtFirst(g)
      await ctx.checkpoint(
        'half-ends-without-a-run',
        {
          readBack: async () => {
            await shown(g.page, '[aria-label*="Bottom 1st"]')
            await scoreShown(g, 0)
          }
        },
        g.m
      )
    }
  }
})
