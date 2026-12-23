import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { placeOffered } from '../../../rigs/fieldPointer'
import {
  choiceCopy,
  fillOf,
  labelHolding,
  labelled,
  LOADED,
  overrideBases,
  present,
  shot,
  shown,
  withFieldGame
} from '../../../rigs/scoring/port/batter-and-runners'

type Case = 'loaded-safe' | 'loaded-out' | 'empty-out'

/**
 * A dropped third strike, from More with two strikes on a phone-sized
 * screen, goes straight to the one decision it needs, with no edit window
 * and no Back: with the bases loaded and two out, the home plate decision
 * for the runner from third (Safe or Out, no subtitle); with the bases
 * empty, the batter's own runner decision (Safe or Out, At First, centred
 * in 10.5 px).
 *
 * - loaded-safe: Safe scores the run, opens the edit window with the
 *   bottom Finish at-bat in the field's green, and the next batter is up.
 * - loaded-out, empty-out: Out has a fielder placed and the defensive play
 *   finished: the third out ends the half (Bottom 1st), or the next batter
 *   is up, with no run.
 *
 * The page writes nothing but saves.
 */
async function droppedThird(
  ctx: HarnessContext,
  scenario: Case
): Promise<void> {
  const loaded = scenario.startsWith('loaded')
  await withFieldGame(
    ctx,
    { size: { width: 390, height: 844 }, observeNetwork: true },
    async ({ scorer, page, m, unexpected }) => {
      if (loaded) await overrideBases({ scorer, page }, LOADED)
      await scorer.click('Open scoring menu')
      await scorer.click('Overrides')
      await scorer.click('Strikes 2')
      if (loaded) await scorer.click('Outs 2')
      await scorer.click('Apply Override')
      await scorer.click('More')
      await scorer.click('Dropped Third Strike')
      const decision = loaded
        ? 'Home plate decision for Player 8'
        : 'Runner decision for Jordan K.'
      await shown(page, labelled(decision), 30000)
      await ctx.checkpoint(
        'decision-asked-at-once',
        {
          readBack: async () => {
            expect(await present(page, labelled(decision))).equals(true)
            expect(await present(page, labelled('Time to edit play'))).equals(
              false
            )
            expect(await present(page, labelled('Back'))).equals(false)
            expect(await page.$$(labelled('Safe'))).has.length(1)
            for (const label of ['Safe', 'Out']) {
              const copy = await choiceCopy(page, label)
              expect(copy.text).equals(label + (loaded ? '' : 'At First'))
              // Automatic home-queue decisions deliberately have no
              // subtitle; a runner-action destination uses At First.
              if (!loaded) {
                expect(copy.subtitleSize).equals('10.5px')
                expect(copy.align).equals('center')
              }
            }
          }
        },
        m
      )
      await shot(ctx, m, `dropped-third-${scenario}`)
      if (scenario === 'loaded-safe') {
        await scorer.click('Safe')
        await shown(page, labelled('Time to edit play'), 30000)
        await shown(page, labelHolding('Owls 1 · Hawks 0'))
        await ctx.checkpoint(
          'run-scored-edit-window',
          {
            readBack: async () => {
              expect(
                await present(page, labelHolding('Owls 1 · Hawks 0'))
              ).equals(true)
              expect(await fillOf(page, 'Bottom Finish at-bat')).equals(
                'rgb(43, 66, 33)'
              )
            }
          },
          m
        )
        await scorer.click('Bottom Finish at-bat')
        await shown(page, labelHolding('Batter Player 2'))
      } else {
        await scorer.click('Out')
        await placeOffered(scorer.field())
        await scorer.click('Bottom Finish defensive play')
        await shown(
          page,
          scenario === 'loaded-out'
            ? labelHolding('Bottom 1st')
            : labelHolding('Batter Player 2'),
          30000
        )
        await shown(page, labelHolding('Owls 0 · Hawks 0'))
      }
      await ctx.checkpoint(
        'play-finished',
        {
          readBack: async () => {
            expect(
              await present(
                page,
                labelHolding(
                  scenario === 'loaded-safe'
                    ? 'Owls 1 · Hawks 0'
                    : 'Owls 0 · Hawks 0'
                )
              )
            ).equals(true)
            expect(
              await present(
                page,
                labelHolding(
                  scenario === 'loaded-out' ? 'Bottom 1st' : 'Batter Player 2'
                )
              )
            ).equals(true)
            expect(unexpected).deep.equals([])
          }
        },
        m
      )
    }
  )
}

export default defineHarness({
  id: 'scoring/dropped-third-strike/automatic-runner-decision',
  title:
    'A dropped third strike goes straight to the one runner decision it needs',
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
    'loaded-safe': async ctx => {
      await droppedThird(ctx, 'loaded-safe')
    },
    'loaded-out': async ctx => {
      await droppedThird(ctx, 'loaded-out')
    },
    'empty-out': async ctx => {
      await droppedThird(ctx, 'empty-out')
    }
  }
})
