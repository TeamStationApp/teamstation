import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * Reordering the lineup from the keyboard: Space grabs the focused row,
 * the arrows move it and Enter drops it; a second grab moved and let go
 * with Escape cancels only that grab, keeping the earlier edits, which Save
 * Rosters keeps. With no grab, Escape closes the roster sheet.
 */

const ORDER = '[data-roster-target^="lineup-"][data-roster-player]'

const order = async (r: Rosters): Promise<Array<string | null>> =>
  await r.read(
    (css: string) =>
      Array.from(document.querySelectorAll(css)).map(n =>
        n.getAttribute('data-roster-player')
      ),
    ORDER
  )

/**
 * Focuses Jordan K.'s lineup row with a press on its name, between its grip
 * and its Remove button: a short press picks nothing up.
 */
async function focusJordan(r: Rosters): Promise<void> {
  const row = '[aria-label="Reorder Jordan K."]'
  const box = await r.still(row)
  await r.m.tapOnPoint(
    tapPoint({ x: box.x + box.width * 0.45, y: box.y + box.height / 2 })
  )
  await r.until(
    'Jordan K.’s row focused',
    (css: string) => document.activeElement === document.querySelector(css),
    [row]
  )
}

export default defineHarness({
  id: 'scoring/roster-lineup/keyboard-grab-escape',
  title:
    'Escape cancels only the keyboard lineup grab and keeps the earlier draft edits',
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
    'desktop-keyboard': async ctx => {
      const r = await openRosters(ctx, { width: 1200, height: 900 })
      await r.rosters('Lineup')
      await r.tap('Remove Player 2')
      await r.tap('Remove Player 3')
      await r.tap('Add Player 3 to Lineup')
      await r.tap('Add Player 2 to Lineup')
      await focusJordan(r)
      for (const key of ['Space', 'ArrowDown', 'ArrowDown', 'Enter'])
        await r.key(key)
      const away = (n: number): string => r.player('away', n)
      await r.until(
        'Jordan K. third',
        (css: string, id: string) =>
          document
            .querySelectorAll(css)[2]
            .getAttribute('data-roster-player') === id,
        [ORDER, away(1)]
      )
      const before = await order(r)
      await r.check('keyboard-reorder', async () => {
        expect(before.slice(0, 3)).deep.equals([away(4), away(5), away(1)])
        expect(before.slice(-2)).deep.equals([away(3), away(2)])
      })
      await r.key('Space')
      await r.key('ArrowDown')
      await r.key('Escape')
      await r.shown('[aria-label="Save Rosters"]')
      await r.check('escape-cancels-only-the-grab', async () => {
        expect(await order(r)).deep.equals(before)
      })
      await r.tap('Save Rosters')
      await r.shown('[aria-label="Undo Set team roster"]')
      await r.rosters('Lineup')
      await r.check('saved-order', async () => {
        expect(await order(r)).deep.equals(before)
      })
      await r.shown('[role="dialog"]')
      await focusJordan(r)
      await r.key('Escape')
      await r.gone('[aria-label="Save Rosters"]')
      await r.check('escape-closes-the-sheet', async () => {
        expect(
          await r.read(
            () => document.querySelector('[aria-label="Save Rosters"]') != null
          )
        ).equals(false)
      })
    }
  }
})
