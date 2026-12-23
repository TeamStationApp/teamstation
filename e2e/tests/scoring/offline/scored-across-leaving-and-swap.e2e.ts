import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type ScoringWeb,
  withScoring
} from '../../../rigs/scoring/port/offline'

/**
 * Scoring goes on with no connection: across leaving the scoring screen and
 * coming back, and across a swap of home and away, which resets the plays.
 * Nothing reaches the server while it is unreachable; once it answers again
 * the swap, then every pitch after it, are saved.
 */

const balls = (n: number): string => `[aria-label*=" ${n} balls "]`
const SWAPPED = '[aria-label^="Hawks 0 · Owls 0"]'

/**
 * Back to the Score screen, and Full game scoring again once the scoring
 * screen and its field have gone. `offlineSaid`: the Score screen shows the
 * offline banner (the scorer, as on the phone, draws none of the shell's
 * chrome).
 */
async function backAndReturn(
  ctx: HarnessContext,
  s: ScoringWeb,
  step: string,
  offlineSaid = false
): Promise<void> {
  await s.back()
  await s.shown('[aria-label="Full game scoring"]')
  if (offlineSaid)
    await ctx.checkpoint(`${step}-offline-banner`, {
      expect: [{ text: '^Full game scoring$' }],
      readBack: async () => {
        await s.shown('[data-testid="offlineBanner"]')
      }
    })
  await s.gone('[aria-label^="Baseball field"]')
  await s.tap('Full game scoring')
  await s.at(s.path('/score'))
  await s.shown('canvas, [aria-label="Retry loading scoring"]', 20000)
}

export default defineHarness({
  id: 'scoring/offline/scored-across-leaving-and-swap',
  title:
    'Scoring offline survives leaving, coming back and a swap, and every pitch is saved once online',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  // It holds the stack's API (api-hang), which every scenario on the stack sees.
  exclusive: true,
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
  // The unreachable server is set by the scenario itself.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'every-pitch-reaches-server': async ctx => {
      const setup = {
        path: (game: string) => `/games/${game}`,
        observeNetwork: true
      }
      await withScoring(ctx, setup, async s => {
        await s.startScoring()
        await s.shown('canvas')
        await s.tap('Ball')
        await ctx.checkpoint('first-ball-saved', {
          readBack: async () => {
            await eventually(async () => {
              expect((await s.serverCount())?.balls).equals(1)
            }, 15000)
          }
        })

        // The connection goes: nothing reaches the server from here.
        await s.hang(true)
        await s.tap('Ball')
        await s.shown(balls(2), 20000)
        await backAndReturn(ctx, s, 'leave', true)
        // Scoring opens on the pitches the tab's own copy holds.
        await s.shown(balls(2), 20000)
        await s.shot('offline-return')
        await ctx.checkpoint('opened-offline', {
          expect: [{ text: '^Retry loading scoring$', absent: true }],
          readBack: async () => {
            expect(await s.has(balls(2)), 'the two balls the tab holds').equals(
              true
            )
          }
        })
        await s.tap('Ball')
        await s.shown(balls(3), 20000)

        // Home and away swapped, still offline: the plays are reset, and
        // the scorer goes on on the swapped sides.
        await s.tap('Open scoring menu')
        await s.tap('Swap Home and Away')
        await s.tap('Reset and Swap')
        await s.shown(SWAPPED, 20000)
        await s.tap('Ball')
        await s.shown(balls(1), 20000)
        await backAndReturn(ctx, s, 'swapped')
        await s.shown(SWAPPED, 20000)
        await s.shown(balls(1), 20000)
        await s.tap('Ball')
        await s.shown(balls(2), 20000)
        await ctx.checkpoint('nothing-sent-offline', {
          readBack: async () => {
            expect(
              await s.serverSwapped(),
              'nothing sent while offline'
            ).equals(false)
          }
        })

        // The connection comes back: the swap, then the pitches after it.
        await s.hang(false)
        await ctx.checkpoint('swap-and-pitches-saved', {
          readBack: async () => {
            await eventually(
              async () => {
                expect(await s.serverSwapped(), 'the swap saved').equals(true)
                expect((await s.serverCount())?.balls).equals(2)
              },
              60000,
              500
            )
            expect(await s.has(balls(2))).equals(true)
            expect(s.unexpected, 'writes that are not saves').deep.equals([])
          }
        })
      })
    }
  }
})
