import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { SAVED_PLAY } from '../../../rigs/scoring/gameWrites'
import {
  centre,
  type Rosters,
  rostersOn,
  SCORER,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'
import { openScoringBrowser } from '../../../rigs/scoring/scoringPage'
import { enabled } from '../../../rigs/scoring/webScorer'

/**
 * The scoring screen as `openRosters` opens it, its writes watched, but
 * signed in at `size` itself: `openRosters` signs in taller and then resizes,
 * which a Mason browser cannot (mason#68).
 */
async function openAtSize(
  ctx: HarnessContext,
  size: { width: number; height: number }
): Promise<Rosters> {
  const world = await ctx.fixture(WORLD)
  const { control, origin } = ctx.stack
  if (control == null)
    throw new BlockedError('this stack has no rateLimits control')
  await control.rateLimits({ clear: ['password', 'passwordParameters'] })
  const { session: web, page } = await openScoringBrowser(ctx, size)
  page.setDefaultTimeout(15000)
  await web.m.openLink({ link: `${origin}/` })
  await ctx.signIn(SCORER, web.m)
  const r = rostersOn({ ctx, world, web, page, asked: { watchWrites: true } })
  await r.scorer.go(`/games/${world.ids.game}/score`)
  await r.shown(enabled('Open scoring menu'), 30000)
  return r
}

/**
 * The Overrides sheet on a small phone (375 × 667): no separate Correct
 * runners step, the Inning row's divider spans its label and value, and the
 * runners scroll up inside the sheet to clear its pinned Apply Override,
 * which stays where it was. A runner chosen inline for third shows there,
 * and Apply makes it one undoable override: the page's only write, which
 * stores that runner on third in a game with no play and no score.
 */
export default defineHarness({
  id: 'scoring/overrides/inline-runners',
  title:
    'Inline override runners scroll clear of the pinned Apply on a small phone',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: [WORLD],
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
    'small-phone': async ctx => {
      const height = 667
      const r = await openAtSize(ctx, { width: 375, height })
      await r.menu('Overrides')
      await r.shown('[aria-label="Apply Override"]')
      await r.check('inline-runners-and-divider', async () => {
        expect(
          await r.read(
            () =>
              document.querySelector('[aria-label="Correct runners"]') != null
          )
        ).equals(false)
        const divider = await r.read(() => {
          const row = document.querySelector('[aria-label="Inning"]')!
          const label = row.firstElementChild!.getBoundingClientRect()
          const value = row.lastElementChild!.getBoundingClientRect()
          const line = row.nextElementSibling!.getBoundingClientRect()
          return {
            left: line.left - label.left,
            right: line.right - value.right
          }
        })
        expect(Math.abs(divider.left)).lessThan(1)
        expect(Math.abs(divider.right)).lessThan(1)
      })
      await r.idle()
      const apply = '[aria-label="Apply Override"]'
      const before = (await r.still(apply)).y
      // Scrolled inside the sheet until third base clears the footer.
      const content = '[data-testid="Scoring sheet content"]'
      await r.wheel(
        'brought third base above the footer',
        centre(await r.box(content)),
        2,
        () => {
          const row = document
            .querySelector('[aria-label="Third base"]')!
            .getBoundingClientRect()
          const footer = document
            .querySelector('[data-testid="Scoring sheet footer"]')!
            .getBoundingClientRect()
          return row.bottom <= footer.top && row.top > 0
        }
      )
      const after = (await r.still(apply)).y
      await r.check('apply-stays-pinned', async () => {
        expect(Math.abs(after - before)).lessThan(1)
        expect(after).lessThan(height)
      })
      await r.tap('Third base')
      await r.tap('Choose Third base Player 2 #2')
      await r.check('runner-on-third', async () => {
        expect(
          await r.read(() =>
            String(
              document.querySelector('[aria-label="Third base"]')!.textContent
            )
          )
        ).includes('Player 2')
      })
      await r.shot('inline-runners-after')
      await r.tap('Apply Override')
      await ctx.checkpoint(
        'override-applied',
        {
          expect: [{ text: '^Undo Override game state$' }],
          readBack: async () => {
            const { game } = r.scorer
            await game.settle({
              // Apply Override.
              writes: [game.saves(1)],
              changes: {
                ...SAVED_PLAY,
                'events.currentPlay': after => {
                  expect(after.about.atBatIndex).equals(0)
                  const { actions } = after.teamStation
                  expect(actions).length(1)
                  expect(actions[0]).include({
                    type: 'gameFlow',
                    kind: 'override'
                  })
                  expect(actions[0].bases).deep.equals([
                    null,
                    null,
                    Number(r.player('away', 2))
                  ])
                }
              }
            })
          }
        },
        r.m
      )
      await r.scorer.finished()
    }
  }
})
