import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { dropOfferedRunner, placeOffered } from '../../../rigs/fieldPointer'
import {
  chooseHit,
  openFieldGame,
  present,
  stays
} from '../../../rigs/scoring/port/scoring-port-home-runs-b'

/**
 * The batter's own runner retired in the play he made: a Double, then the
 * runner dropped on Out. The screen asks for the next defender and keeps
 * asking (it does not time out on its own for ten and a half seconds); the
 * out is made by the one defender, or with an assist from the next, and
 * Finish ends the at-bat with no runner left: Player 2 bats, nothing is left
 * to edit, and the count is 0-0 with one out.
 */

const NEXT_DEFENDER = '[aria-label^="Tap or drag the next defender"]'

async function retiresCurrentRunner(
  ctx: HarnessContext,
  sameDefender: boolean
): Promise<void> {
  const game = await openFieldGame(ctx)
  const { scorer, page, field } = game
  await chooseHit(game, 'Double')
  await page.waitForSelector('[aria-label="Time to edit play"]', {
    timeout: 30000
  })
  await dropOfferedRunner(field, 'Out')
  await page.waitForSelector(NEXT_DEFENDER)
  await stays(
    async () => await present(page, NEXT_DEFENDER),
    10500,
    'The next-defender prompt'
  )
  await ctx.checkpoint(
    'next-defender-held',
    { expect: [{ text: 'Tap or drag the next defender' }] },
    game.m
  )
  if (!sameDefender) await placeOffered(field, 1)
  await scorer.click('Finish defensive play')
  await page.waitForSelector('[aria-label*="Batter Player 2"]', {
    timeout: 30000
  })
  const editable = await present(page, '[aria-label="Time to edit play"]')
  await page.waitForSelector('[aria-label*="0 balls 0 strikes 1 outs"]')
  await ctx.checkpoint(
    'finished',
    {
      expect: [
        { text: 'Batter Player 2' },
        { text: '0 balls 0 strikes 1 outs' },
        { text: '^Time to edit play$', absent: true }
      ],
      readBack: async () => {
        expect(editable, 'a play left to edit once Player 2 bats').equals(false)
      }
    },
    game.m
  )
}

export default defineHarness({
  id: 'scoring/current-play-runner/retire-and-finish',
  title: "Retiring the batter's runner in his own play finishes the at-bat",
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
    'one-defender': async ctx => {
      await retiresCurrentRunner(ctx, true)
    },
    'with-an-assist': async ctx => {
      await retiresCurrentRunner(ctx, false)
    }
  }
})
