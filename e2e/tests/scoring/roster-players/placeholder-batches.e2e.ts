import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { appFetchThroughWindow } from '../../../rigs/appFetch'
import { rosterPane } from '../../../rigs/rosterPane'
import {
  filmed,
  normalMotion,
  rest,
  sampleStep,
  SLOWER,
  slowMotion
} from '../../../rigs/scoring/motionSteps'
import {
  addPlaceholders,
  openPlaceholderSheet,
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'
import { SAVED_ROSTERS } from '../../../rigs/scoring/savedRosters'

/**
 * Placeholder players on a phone window (390 × 844): the count sheet's own
 * Cancel closes it alone; batches of one and sixteen add OWLS A … OWLS Q to
 * the away bench (17 rows), the home team shows none of them and takes its
 * own HAWKS A. Saved and undone, the guests stay on the bench (Paul,
 * 2026-11-29), and a batch added and then cancelled comes back too, since the
 * editor makes each guest on the server as it is added: Cancel drops the row,
 * and the read that follows brings it back. The page sends a request for each
 * guest, the save and its Undo, and nothing else.
 */

/**
 * The longest a read may be held. The app gives up on one after ten seconds
 * and goes by the game it has stored, without the guest: held that long, the
 * row would test a dead link.
 */
const LONGEST_HOLD_MS = 5000

const BENCH = '[data-roster-target="roster"] [data-roster-player]'

/**
 * Holds the page's reads while `window.__holdReads` is set, so that the read
 * that follows Cancel answers only once the row it brings back has gone. Let
 * go, it says how long the first of them was held, by the wall clock, which
 * `slowMotion` leaves alone.
 */
const HELD_READS = `
  (() => {
    const own = window.fetch.bind(window);
    let waiting = [];
    let since = 0;
    window.__heldReads = () => waiting.length;
    window.__holdReads = false;
    window.__releaseReads = () => {
      window.__holdReads = false;
      const now = waiting;
      waiting = [];
      now.forEach(go => { go() });
      return Date.now() - since;
    };
    window.fetch = (input, init) => {
      const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      if (!window.__holdReads || method !== 'GET') return own(input, init);
      if (waiting.length === 0) since = Date.now();
      return new Promise(resolve => { waiting.push(resolve) }).then(() => own(input, init));
    };
  })()
`

/** A guest's card on the Roster tab. */
const card = (name: string): string =>
  `[data-testid="Edit roster players"] [role="button"][aria-label*="${name}"]`

const benchCount = async (r: Rosters): Promise<number> =>
  await r.read((css: string) => document.querySelectorAll(css).length, BENCH)

/**
 * Players are made on the roster (`addPlaceholders` goes there, or uses the
 * player sheet still open); the bench is on the lineup.
 */
async function add(r: Rosters, count: 1 | 16): Promise<void> {
  await addPlaceholders(r, count)
  await r.tap('Lineup')
  await rosterPane(r.page, 'Lineup')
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
        { watchWrites: true }
      )
      await appFetchThroughWindow(r.page)
      await r.page.evaluate(HELD_READS)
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
      // The away team's rows go with its pane.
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
      // A batch of one, added and cancelled on the Roster tab with its row and
      // the Create Player card under it in view: once measured, once on film.
      await r.tap('Roster')
      const toEnd = async (): Promise<void> => {
        await r.m.evalBrowserScript({
          script: `const list = document.querySelector('[data-testid="Edit roster players"]'); list.scrollTop = list.scrollHeight`
        })
      }
      // The list stands at its end already.
      const added = async (name: string): Promise<void> => {
        await addPlaceholders(r, 1)
        await r.shown(card(name))
        await r.still(card(name))
      }
      const cancelled = async (name: string): Promise<void> => {
        await r.read(() => {
          ;(window as any).__holdReads = true
        })
        await r.tap('Cancel')
        // Its row shrinks away before the read that follows can answer.
        await r.gone(card(name))
      }
      const readAgain = async (name: string): Promise<void> => {
        await r.until('a read after Cancel', () => {
          return (window as any).__heldReads() > 0
        })
        const held = await r.read(
          () => (window as any).__releaseReads() as number
        )
        if (held > LONGEST_HOLD_MS)
          throw new Error(
            `The row held the read after Cancel for ${held} ms, over ${LONGEST_HOLD_MS}`
          )
        await r.shown(card(name))
      }
      await toEnd()
      // Some forty rows are drawn anew at once.
      await slowMotion(r.page, 2 * SLOWER)
      await sampleStep(
        ctx,
        r.page,
        'a guest grows in',
        async () => {
          await added('OWLS R')
        },
        // The sheets he is made on come and go over the list.
        { only: /OWLS|Add Existing Player badge|Create Player badge/ }
      )
      // One step: each waits for the slowed page to come to rest before and
      // after it, and the read would be held through both waits.
      await sampleStep(
        ctx,
        r.page,
        'Cancel shrinks him out and the read grows him back',
        async () => {
          await cancelled('OWLS R')
          await readAgain('OWLS R')
        }
      )
      await normalMotion(r.page)
      await toEnd()
      await filmed(ctx, r.m, 'roster-tab-motion.mp4', async () => {
        await added('OWLS S')
        await rest()
        await cancelled('OWLS S')
        await rest()
        await readAgain('OWLS S')
      })
      await r.tap('Back')
      await r.gone('[aria-label="Save Rosters"]')
      await r.rosters('Lineup')
      // A cancelled batch's guest stays too, as the saved ones do after Undo.
      await r.until(
        'OWLS S on the bench',
        () => {
          const node = document.querySelector(
            '[aria-label="Add OWLS S to Lineup"]'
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
        expect(await benchCount(r)).equals(19)
      })
      await r.tap('Back')
      await r.check('only-its-writes', async () => {
        const { game } = r.scorer
        await game.settle({
          writes: [
            // Each guest is a request of his own: 1, 16, 1 at home, R and S.
            {
              method: 'POST',
              path: `/api/v1${game.page}/guest-players`,
              count: 20
            },
            // Save Rosters and its Undo.
            game.saves(2)
          ],
          changes: {
            ...SAVED_ROSTERS,
            'game.guestPlayers': after => {
              expect(after.away).length(19)
              expect(after.home).length(1)
            },
            // Their ids beside them.
            'game.guests': after => {
              expect(after.away).length(19)
              expect(after.home).length(1)
            },
            'events.currentPlay': after => {
              expect(after.about.atBatIndex).equals(0)
            }
          }
        })
      })
      await r.scorer.finished()
    }
  }
})
