import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { rosterPane } from '../../../rigs/rosterPane'
import {
  centre,
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'

/**
 * The roster sheet with touch on a phone window (390 × 740): tapped bench
 * names are appended to the lineup in the order tapped, with no Move
 * buttons; a finger slid across the team and mode selectors switches them;
 * on Defense a tap never fills a position while a drag onto C replaces the
 * catcher; and a lineup row picked up by its grip and held at the list's
 * foot scrolls the lineup and drops there. Cancel puts the order back. No
 * write is one the screen makes only by mistake.
 */

/** A finger slid from the middle of `from` to the middle of `to`. */
async function swipe(
  r: Rosters,
  from: string,
  to: string,
  lift = false
): Promise<void> {
  const a = centre(await r.still(from))
  const b = centre(await r.box(to))
  await r.down(a, 'touch')
  try {
    // A card is held until it lifts (the old test's 550 ms hold); a
    // selector swipes at once.
    if (lift) await r.shown('[data-testid="Roster dragged card"]')
    await r.move(b, 12)
  } finally {
    await r.up()
  }
}

export default defineHarness({
  id: 'scoring/roster-lineup/taps-swipes-autoscroll',
  title:
    'Tapped names append, selectors swipe, defense drags replace, and a held lineup drag auto-scrolls',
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'phone-touch': async ctx => {
      const size = { width: 390, height: 740 }
      const r = await openRosters(ctx, size, {
        touch: size,
        observeNetwork: true
      })
      await r.rosters('Lineup')
      await r.tap('Remove Player 2')
      await r.tap('Remove Player 3')
      await r.tap('Add Player 3 to Lineup')
      await r.tap('Add Player 2 to Lineup')
      await r.check('taps-append-in-order', async () => {
        expect(
          await r.read(() =>
            Array.from(
              document.querySelectorAll(
                '[data-roster-target^="lineup-"][data-roster-player]'
              )
            )
              .map(n => n.getAttribute('data-roster-player'))
              .slice(-2)
          )
        ).deep.equals([r.player('away', 3), r.player('away', 2)])
        expect(
          await r.read(
            () =>
              document.querySelectorAll('[aria-label^="Move Player"]').length
          )
        ).equals(0)
      })
      await swipe(r, '[aria-label="Away Team"]', '[aria-label="Home Team"]')
      await rosterPane(r.page, 'Home Team')
      await swipe(r, '[aria-label="Lineup"]', '[aria-label="Defense"]')
      await rosterPane(r.page, 'Defense')
      await r.tap('Clear P')
      // A tap in defense never implies a slot; a direct drag replaces C.
      await r.tap('Player 1')
      await r.check('tap-fills-nothing', async () => {
        expect(
          await r.read(() =>
            String(
              document.querySelector('[data-roster-target="defense-P"]')!
                .textContent
            )
          )
        ).includes('Unassigned')
      })
      await swipe(
        r,
        `[data-roster-target="roster"] [data-roster-player="${r.player('home', 1)}"]`,
        '[data-roster-target="defense-C"]',
        true
      )
      await r.until('Player 1 catching', () =>
        String(
          document.querySelector('[data-roster-target="defense-C"]')!
            .textContent
        ).includes('Player 1')
      )
      await r.check('catcher-replaced', async () => {
        expect(
          await r.read(
            (css: string) => document.querySelector(css) != null,
            `[data-roster-target="roster"] [data-roster-player="${r.player('home', 2)}"]`
          )
        ).equals(true)
      })
      await swipe(r, '[aria-label="Home Team"]', '[aria-label="Away Team"]')
      await swipe(r, '[aria-label="Defense"]', '[aria-label="Lineup"]')
      await rosterPane(r.page, 'Away Team')
      await rosterPane(r.page, 'Lineup')
      const lineup = '[aria-label="Batting lineup"]'
      await r.wheel(
        'scrolled the lineup to its top',
        centre(await r.box(lineup)),
        -5,
        (css: string) => document.querySelector(css)!.scrollTop === 0,
        [lineup]
      )
      const from = centre(await r.still('[aria-label="Drag Jordan K."]'))
      const list = await r.box(lineup)
      const edge = { x: list.x + list.width / 2, y: list.y + list.height - 12 }
      await r.down(from, 'touch')
      try {
        await r.until(
          'the lifted row to collapse',
          () =>
            document
              .querySelector('[data-roster-target="lineup-0"]')!
              .getBoundingClientRect().height < 1
        )
        await r.move(edge)
        await r.until(
          'the lineup to scroll under the held row',
          (css: string) => document.querySelector(css)!.scrollTop > 40,
          [lineup]
        )
      } finally {
        await r.up()
      }
      const jordan = r.player('away', 1)
      await r.until(
        'Jordan K. dropped down the lineup',
        (id: string) =>
          document
            .querySelector('[data-roster-target="lineup-0"]')!
            .getAttribute('data-roster-player') !== id,
        [jordan]
      )
      await r.shot('roster-slider-drag')
      // Cancel puts him back on top in the sheet it leaves open.
      await r.tap('Cancel')
      await r.until(
        'Jordan K. first again',
        (id: string) =>
          document
            .querySelector('[data-roster-target="lineup-0"]')!
            .getAttribute('data-roster-player') === id,
        [jordan]
      )
      await r.tap('Back')
      await r.gone('[aria-label="Save Rosters"]')
      await r.rosters('Lineup')
      await r.check('cancel-restores-order', async () => {
        expect(
          await r.read(() =>
            document
              .querySelector('[data-roster-target="lineup-0"]')!
              .getAttribute('data-roster-player')
          )
        ).equals(jordan)
        expect(await r.unexpected()).deep.equals([])
      })
    }
  }
})
