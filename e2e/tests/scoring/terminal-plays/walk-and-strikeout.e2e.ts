import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  labelHolding,
  labelled,
  openFieldScorer,
  showing,
  visible
} from '../../../rigs/scoring/port/runner-outs'

/**
 * A fourth ball or a third strike ends the at-bat on its own: the next
 * batter comes up with no edit window, the count and outs show the walk or
 * the strikeout, and Undo puts the last pitch back.
 */
async function terminal(ctx: HarnessContext, walk: boolean): Promise<void> {
  const s = await openFieldScorer(ctx, { size: { width: 1200, height: 900 } })
  const pitches = walk ? 4 : 3
  for (let i = 0; i < pitches; i++)
    await s.scorer.click(walk ? 'Ball' : 'Called Strike')
  const after = labelHolding(
    `0 balls 0 strikes ${walk ? 0 : 1} outs · Pitches ${pitches}`
  )
  await visible(s.page, labelHolding('Batter Player 2'), 20000)
  await visible(s.page, after)
  await ctx.checkpoint(
    walk ? 'walk-completed' : 'strikeout-completed',
    {
      readBack: showing(s.page, [
        { css: labelHolding('Batter Player 2') },
        { css: after },
        { css: labelled('Time to edit play'), absent: true }
      ])
    },
    s.m
  )
  await s.scorer.press('[aria-label^="Undo "]', 'Undo')
  const undone = labelHolding(
    `${walk ? '3 balls 0' : '0 balls 2'} strikes 0 outs`
  )
  await visible(s.page, undone)
  await ctx.checkpoint(
    walk ? 'walk-undone' : 'strikeout-undone',
    { readBack: showing(s.page, [{ css: undone }]) },
    s.m
  )
}

export default defineHarness({
  id: 'scoring/terminal-plays/walk-and-strikeout',
  title:
    'A walk or a strikeout completes the at-bat with no edit window, and Undo restores the count',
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
    walk: async ctx => {
      await terminal(ctx, true)
    },
    strikeout: async ctx => {
      await terminal(ctx, false)
    }
  }
})
