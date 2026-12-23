import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  addPlaceholders,
  openPlaceholderSheet,
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'

/**
 * Placeholder players on a phone window (390 × 844): the count sheet's own
 * Cancel closes it alone; batches of one and sixteen add OWLS A … OWLS Q to
 * the away bench (17 rows), the home team shows none of them and takes its
 * own HAWKS A. Saved and undone, the guests stay on the bench (Paul,
 * 2026-11-29), and a batch added and then cancelled stays too, since the
 * editor makes each guest on the server as it is added. No write is one the
 * screen makes only by mistake.
 */

const BENCH = '[data-roster-target="roster"] [data-roster-player]'

const benchCount = async (r: Rosters): Promise<number> =>
  await r.read((css: string) => document.querySelectorAll(css).length, BENCH)

/**
 * Players are made on the roster (`addPlaceholders` goes there, or uses the
 * player sheet still open); the bench is on the lineup.
 */
async function add(r: Rosters, count: 1 | 16): Promise<void> {
  await addPlaceholders(r, count)
  await r.tap('Lineup')
}

export default defineHarness({
  id: 'scoring/roster-players/placeholder-batches',
  title:
    'Placeholder batches add to one team, survive Undo and Cancel, and their sheet cancels alone',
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
    'phone-window': async ctx => {
      const r = await openRosters(
        ctx,
        { width: 390, height: 844 },
        { observeNetwork: true }
      )
      await r.rosters()
      await openPlaceholderSheet(r)
      // The count sheet's Cancel, the last one drawn.
      await r.idle()
      await r.tap('Cancel')
      await r.gone('[aria-label="Number of placeholder players"]')
      await r.shown('[aria-label="Save Rosters"]')
      await add(r, 1)
      await add(r, 16)
      await r.check('seventeen-away-guests', async () => {
        expect(
          await r.read(
            () =>
              document.querySelector('[aria-label="Add OWLS Q to Lineup"]') !=
              null
          )
        ).equals(true)
        expect(await benchCount(r)).equals(17)
      })
      await r.tap('Home Team')
      // The away team's rows stay drawn but hidden: none shows for the home team.
      await r.gone('[aria-label="Add OWLS A to Lineup"]', 5000)
      await add(r, 1)
      await r.check('home-guest', async () => {
        expect(
          await r.read(
            () =>
              document.querySelector('[aria-label="Add HAWKS A to Lineup"]') !=
              null
          )
        ).equals(true)
      })
      await r.tap('Save Rosters')
      await r.tap('Undo Set team roster')
      await r.rosters('Lineup')
      // Undo of a roster save keeps the placeholder guests it created, once
      // the reopened sheet has drawn its rows.
      await r
        .until(
          'seventeen bench rows',
          (css: string) => document.querySelectorAll(css).length === 17,
          [BENCH],
          { timeout: 10000 }
        )
        .catch(() => undefined)
      await r.check('undo-keeps-guests', async () => {
        expect(await benchCount(r)).equals(17)
      })
      await add(r, 1)
      await r.tap('Cancel')
      await r.rosters('Lineup')
      // A cancelled batch's guest stays too, as the saved ones do after Undo.
      await r.until(
        'OWLS R on the bench',
        () => {
          const node = document.querySelector(
            '[aria-label="Add OWLS R to Lineup"]'
          )
          if (node == null) return false
          const b = node.getBoundingClientRect()
          return (
            node.checkVisibility({ visibilityProperty: true }) &&
            b.width > 0 &&
            b.height > 0
          )
        },
        [],
        { timeout: 5000 }
      )
      await r.check('cancel-keeps-guest', async () => {
        expect(await benchCount(r)).equals(18)
      })
      await r.tap('Cancel')
      await r.check('no-stray-writes', async () => {
        expect(r.unexpected).deep.equals([])
      })
    }
  }
})
