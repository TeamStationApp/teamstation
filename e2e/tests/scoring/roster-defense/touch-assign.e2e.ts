import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  openRosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'

/**
 * On a phone-sized roster sheet in the runner's browser, with touch: a
 * finger held on the bench pitcher's card and moved onto the cleared
 * pitcher's position puts him there, and Save Rosters saves it as one
 * undoable change, with no write the screen makes only by mistake.
 */
export default defineHarness({
  id: 'scoring/roster-defense/touch-assign',
  title: 'A held touch drag assigns a defender on a phone-sized roster sheet',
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
    'held-touch-onto-pitcher': async ctx => {
      const size = { width: 390, height: 844 }
      const r = await openRosters(ctx, size, {
        touch: size,
        observeNetwork: true
      })
      await r.rosters('Defense')
      await r.tap('Clear P')
      const pitcher = r.player('away', 1)
      const source = `[data-roster-target="roster"] [data-roster-player="${pitcher}"]`
      const target = '[data-roster-target="defense-P"]'
      await r.shown(source)
      const from = await r.still(source)
      const to = await r.box(target)
      await r.down({ x: from.x + 20, y: from.y + 15 }, 'touch')
      try {
        // Held until the card lifts, then moved onto the position.
        await r.shown('[data-testid="Roster dragged card"]')
        await r.move({ x: to.x + 20, y: to.y + 15 })
      } finally {
        await r.up()
      }
      // The server's short name is "Jordan K".
      await r.until(
        'the pitcher on P',
        (css: string) =>
          String(document.querySelector(css)!.textContent).includes('Jordan K'),
        [target]
      )
      await r.shot('rosters-phone')
      // He is back where he stood, which is no change to save: another spot
      // is emptied too.
      await r.tap('Clear RF')
      await r.tap('Save Rosters')
      await r.shown('[aria-label="Undo Set team roster"]')
      await ctx.checkpoint(
        'assigned-and-saved',
        {
          expect: [{ text: '^Undo Set team roster$' }],
          readBack: async () => {
            expect(await r.unexpected()).deep.equals([])
          }
        },
        r.m
      )
    }
  }
})
