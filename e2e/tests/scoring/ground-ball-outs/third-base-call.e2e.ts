import { expect } from 'chai'

import { defineHarness, type HarnessScenario } from '../../../core/spec'
import {
  batterOutAtFirst,
  batterUp,
  groundOut,
  openGround,
  outsShown,
  overrideBases,
  place,
  present,
  scoreShown,
  shown,
  staysNear,
  tapEither,
  waitRunnerNear
} from '../../../rigs/scoring/port/ground-outs'

/**
 * A ground out with a runner on third asks Safe, Out or Back for him at the
 * plate, on the web scoring screen in a phone-sized window. The run is not
 * on the board until he is called safe; called out, the scorer names who
 * took the throw and it is the second out; sent back, he stays on third
 * into the next at-bat and nobody scores.
 */

type Call = 'Safe' | 'Out' | 'Back'

function called(call: Call): HarnessScenario {
  return async ctx => {
    const g = await openGround(ctx)
    await overrideBases(g, [['Third base', 'Player 8']])
    await groundOut(g)
    await batterOutAtFirst(g)
    await shown(g.page, '[aria-label="Home plate decision for Player 8"]')
    await ctx.checkpoint(
      'plate-call-asked',
      {
        readBack: async () => {
          // The run is not on the board until he is called safe.
          await scoreShown(g, 0)
          expect(
            await present(g.page, '[aria-label="Back"]'),
            'Back is offered'
          ).equals(true)
        }
      },
      g.m
    )
    await g.scorer.click(call)
    if (call === 'Safe') {
      await ctx.checkpoint(
        'run-scores',
        {
          readBack: async () => {
            await scoreShown(g, 1)
          }
        },
        g.m
      )
      return
    }
    if (call === 'Out') {
      await place(g, 0)
      await tapEither(g, 'Finish defensive play')
      await batterUp(g, 2)
      await ctx.checkpoint(
        'runner-out-at-home',
        {
          readBack: async () => {
            await outsShown(g, 2)
            await scoreShown(g, 0)
          }
        },
        g.m
      )
      return
    }
    await ctx.checkpoint(
      'runner-back-on-third',
      {
        readBack: async () => {
          await waitRunnerNear(g, 3)
          await scoreShown(g, 0)
        }
      },
      g.m
    )
    await tapEither(g, 'Finish at-bat')
    await batterUp(g, 2)
    await ctx.checkpoint(
      'runner-kept-on-third',
      {
        readBack: async () => {
          await staysNear(g, 3)
          await scoreShown(g, 0)
        }
      },
      g.m
    )
  }
}

export default defineHarness({
  id: 'scoring/ground-ball-outs/third-base-call',
  title: 'A ground out asks Safe, Out or Back for the runner from third',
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
    safe: called('Safe'),
    out: called('Out'),
    back: called('Back')
  }
})
