import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { rosterPane } from '../../../rigs/rosterPane'
import {
  addPlaceholders,
  centre,
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'

/**
 * Touch on the roster sheet's lists (390 × 740, with sixteen placeholders so
 * both lists scroll): a quick flick on a row's body, before the hold,
 * scrolls the bench and the lineup and changes nothing; a held bench card
 * dropped on the second lineup row is added there.
 */

const ORDER = '[data-roster-target^="lineup-"][data-roster-player]'

const order = async (r: Rosters): Promise<string[]> =>
  await r.read(
    (css: string) =>
      Array.from(document.querySelectorAll(css)).map(n =>
        n.getAttribute('data-roster-player')!
      ),
    ORDER
  )

export default defineHarness({
  id: 'scoring/roster-lineup/scroll-before-hold',
  title:
    'A quick touch flick scrolls roster and lineup rows, and only a held drop adds',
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
      const r = await openRosters(ctx, size, { touch: size })
      await r.rosters('Lineup')
      await r.tap('Remove Player 2')
      await addPlaceholders(r, 16)
      await r.shown('[role="dialog"]')
      // Placeholders are made on Roster; the rows to scroll are on Lineup.
      await r.tap('Lineup')
      await rosterPane(r.page, 'Lineup')
      const before = await order(r)
      const player2 = r.player('away', 2)
      for (const [list, row] of [
        [
          'Roster players',
          `[data-roster-target="roster"] [data-roster-player="${player2}"]`
        ],
        ['Batting lineup', '[data-roster-target="lineup-1"]']
      ]) {
        // On the row's body: its grip at the start picks the card up. One
        // quick stroke, well inside the hold's half second: one step, since
        // Mason spends about a quarter second on each.
        const from = centre(await r.still(row))
        await r.down(from, 'touch')
        try {
          await r.move({ x: from.x, y: from.y - 80 })
        } finally {
          await r.up()
        }
        await r.until(
          `${list} scrolled`,
          (label: string) =>
            document.querySelector(`[aria-label="${label}"]`)!.scrollTop > 20,
          [list]
        )
        await r.check(
          `flick-scrolls-${list.toLowerCase().replace(' ', '-')}`,
          async () => {
            expect(await order(r)).deep.equals(before)
          }
        )
      }
      for (const list of ['Roster players', 'Batting lineup']) {
        const css = `[aria-label="${list}"]`
        await r.wheel(
          `scrolled ${list} back`,
          centre(await r.box(css)),
          -5,
          (selector: string) =>
            document.querySelector(selector)!.scrollTop === 0,
          [css]
        )
      }
      const card = `[data-roster-target="roster"] [data-roster-player="${player2}"]`
      const from = await r.still(card)
      const to = await r.box('[data-roster-target="lineup-1"]')
      await r.down({ x: from.x + 20, y: from.y + 20 }, 'touch')
      try {
        await r.shown('[data-testid="Roster dragged card"]')
        await r.move({ x: to.x + 20, y: to.y + 6 })
      } finally {
        await r.up()
      }
      await r.until(
        'Player 2 second in the lineup',
        (id: string) =>
          document
            .querySelector('[data-roster-target="lineup-1"]')!
            .getAttribute('data-roster-player') === id,
        [player2]
      )
      await r.check('held-drop-adds', async () => {
        expect(await order(r)).length(before.length + 1)
      })
    }
  }
})
