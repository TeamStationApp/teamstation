import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  centre,
  openRosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'

/**
 * A lineup row picked up by its grip shows one insertion line, on the edge
 * it will drop at, and no outline on the row under it; dropped there it
 * takes that place, numbered and named. Then the More menu's Put Batter on
 * Base opens its bases level with itself.
 */
export default defineHarness({
  id: 'scoring/roster-lineup/insertion-line',
  title: 'A lineup drag shows one insertion line and drops in its place',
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
    'grip-drag-below-third': async ctx => {
      const r = await openRosters(ctx, { width: 1200, height: 900 })
      await r.rosters('Lineup')
      await r.read(async () => {
        await document.fonts.ready
        return true
      })
      // Every finite animation has finished: the sheet has slid up.
      await r.until('the sheet to settle', () =>
        document
          .getAnimations()
          .every(
            animation =>
              animation.effect == null ||
              animation.effect.getComputedTiming().iterations === Infinity ||
              (!animation.pending && animation.playState !== 'running')
          )
      )
      await r.still('[aria-label="Reorder Jordan K."]')
      // Picked up by its grip; the row's end holds its red X.
      const grip = centre(
        await r.box('[aria-label="Reorder Jordan K."] [data-roster-grip]')
      )
      await r.down(grip)
      try {
        // The lifted row collapses before the destination is measured.
        await r.until(
          'the lifted row to collapse',
          () =>
            document
              .querySelector('[data-roster-target="lineup-0"]')!
              .getBoundingClientRect().height < 1
        )
        const third = await r.box('[data-roster-target="lineup-2"]')
        await r.move({ x: third.x + 20, y: third.y + third.height - 8 }, 10)
        await r.until(
          'the insertion line under the third row',
          () => {
            const line = document.querySelector<HTMLElement>(
              '[aria-label="Lineup insertion point"]'
            )
            if (line == null) return false
            const parent = line.parentElement
            if (parent == null) return false
            return (
              parent.getAttribute('data-roster-target') === 'lineup-2' &&
              line.style.bottom === '-2px'
            )
          },
          [],
          { timeout: 20000 }
        )
        await r.check('one-insertion-line', async () => {
          expect(
            await r.read(
              () =>
                document.querySelectorAll(
                  '[aria-label="Lineup insertion point"]'
                ).length
            )
          ).equals(1)
          expect(
            await r.read(
              () =>
                getComputedStyle(
                  document.querySelector('[data-roster-target="lineup-2"]')!
                ).outlineStyle
            )
          ).equals('none')
        })
      } finally {
        await r.up()
      }
      const jordan = r.player('away', 1)
      await r.until(
        'Jordan K. third',
        (id: string) =>
          document
            .querySelector('[data-roster-target="lineup-2"]')!
            .getAttribute('data-roster-player') === id,
        [jordan],
        { timeout: 20000 }
      )
      await r.check('dropped-third', async () => {
        expect(
          await r.read(() =>
            String(
              document.querySelector('[data-roster-target="lineup-2"]')!
                .textContent
            )
          )
        ).includes('#00 Jordan K.')
      })
      await r.tap('Cancel')
      await r.tap('Back')
      await r.gone('[aria-label="Save Rosters"]')
      await r.tap('More')
      await r.tap('Put Batter on Base')
      await r.shown('[aria-label="First"]')
      await r.check('bases-level-with-their-item', async () => {
        const alignment = await r.read(() => ({
          parent: document
            .querySelector('[aria-label="Put Batter on Base"]')!
            .getBoundingClientRect().top,
          child: document
            .querySelector('[aria-label="First"]')!
            .getBoundingClientRect().top
        }))
        expect(alignment.child).closeTo(alignment.parent, 1)
      })
    }
  }
})
