import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { withScoring } from '../../../rigs/scoring/port/offline'

/**
 * A ball scored with no connection and refused once the connection is back
 * is said on the scoring screen in the server's words, counted in the Score
 * screen's "edits not sent" banner, listed in its sheet, and cleared by
 * taking the server's copy.
 */

const BANNER_TEXT = '[data-testid="offlineBannerText"]'

export default defineHarness({
  id: 'scoring/offline/refused-save-banner',
  title:
    'A refused save shows in the "edits not sent" banner and sheet, and clears',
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
  minutes: 4,
  guards: [],
  // The unreachable and refusing server is set by the scenario itself.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'shown-and-cleared': async ctx => {
      await withScoring(ctx, { path: game => `/games/${game}` }, async s => {
        await s.startScoring()
        await s.shown('canvas')
        // Scored with no connection, then refused once it is back.
        await s.hang(true)
        await s.tap('Ball')
        await s.shown('[aria-label*=" 1 balls "]')
        await s.refuseSaves(true)
        await s.hang(false)
        // The scorer says so on its own screen, in the server's words.
        await s.says('Not sent: Not yours to score', 30000)
        await ctx.checkpoint('refused-on-scoring', {
          expect: [{ text: 'Not sent: Not yours to score' }]
        })

        // The shell's banner, on the Score screen: the scorer, as on the
        // phone, draws none of the shell's chrome.
        await s.back()
        await s.shown('[aria-label="Full game scoring"]')
        await s.gone('[aria-label^="Baseball field"]')
        const bannerText = `(document.querySelector('${BANNER_TEXT}') || {}).textContent`
        // Waited for, then taken as the proof either way: the check says.
        await s.page
          .waitForFunction(`${bannerText} === '1 edit not sent'`, {
            timeout: 30000
          })
          .catch(() => undefined)
        await s.shot('refused-banner')
        await ctx.checkpoint('one-edit-not-sent', {
          expect: [{ text: '^Edits not sent$' }],
          readBack: async () => {
            expect(
              await s.page.evaluate(bannerText),
              'the "1 edit not sent" banner'
            ).equals('1 edit not sent')
          }
        })
        await s.tap('Edits not sent')
        await s.shown('[data-testid="heldEditsSheet"]')
        await s.says('Not yours to score')
        await s.shot('refused-sheet')
        await ctx.checkpoint('held-edits-sheet', {
          expect: [{ text: 'Not yours to score' }]
        })

        await s.refuseSaves(false)
        await s.scorer.press(
          '[aria-label^="Use Server\'s Copy"]',
          "Use Server's Copy"
        )
        await s.gone(BANNER_TEXT, 20000)
        await ctx.checkpoint('banner-cleared', {
          expect: [{ text: '^Edits not sent$', absent: true }],
          readBack: async () => {
            expect(await s.has(BANNER_TEXT), 'the banner').equals(false)
          }
        })
      })
    }
  }
})
