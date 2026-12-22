import { defineHarness } from '../../../core/spec'
import { begin } from '../../../rigs/scoring/scorerSheets'
import { endGameBehavior } from './sheets.e2e'

/**
 * End Game from the scoring menu, its one place, in a phone-sized window of
 * the runner's browser: of an open at-bat (saved with its pitches, and
 * undone), of a ball in play (left out of the book, and brought back by
 * Undo), and before the first pitch.
 * The book is read back from the stack's API after each.
 */
export default defineHarness({
  id: 'scoring/modals/end-game',
  title: 'End Game files what is decided and Undo brings back what it left',
  kind: 'e2e',
  covers: [
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/EndGameConfirmation.tsx',
    'src/common/scoring/session.ts',
    'src/app/field/**'
  ],
  stack: 'isolated',
  fixtures: ['scoring-sheets'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a browser with a GPU.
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
    'from-the-menu': async ctx => {
      const run = await begin(ctx)
      await endGameBehavior(run)
      await ctx.checkpoint(
        'end-game-over',
        { expect: [{ text: 'Game over', timeout: 20000 }] },
        run.s.m
      )
    }
  }
})
