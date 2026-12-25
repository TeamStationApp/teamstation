import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { rosterPane } from '../../../rigs/rosterPane'
import {
  centre,
  focused,
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'

/**
 * The roster sheet on a phone window (390 × 844): it opens with one Cancel
 * and no player form; Defense draws nine positions; the bench pitcher
 * dragged onto the cleared pitcher's position leaves the bench, and clearing
 * him puts him back; Cancel and reopen keep the pitcher. On the Roster tab,
 * Create Player opens with nothing focused: a tap on First Name, then Enter
 * after each field, walks First Name, Last Name and Jersey Number, and the
 * placeholder action stays offered. No write is one the screen makes only
 * by mistake.
 */

const focusIs = async (r: Rosters, label: string): Promise<void> => {
  await focused(r, `[aria-label="${label}"]`)
}

export default defineHarness({
  id: 'scoring/roster-defense/compact-field-player-keys',
  title:
    'The compact defensive field takes a drag, and Enter walks the new player form',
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
      await r.rosters()
      await r.check('one-back-no-player-form', async () => {
        expect(
          await r.read(
            () => document.querySelectorAll('[aria-label="Cancel"]').length
          ),
          'Nothing to cancel'
        ).equals(0)
        expect(
          await r.read(
            () => document.querySelectorAll('[aria-label="Back"]').length
          )
        ).equals(1)
        expect(
          await r.read(
            () =>
              document.querySelector(
                '[aria-label="Create Placeholder Player"]'
              ) != null
          )
        ).equals(false)
      })
      await r.tap('Defense')
      await rosterPane(r.page, 'Defense')
      await r.check('nine-positions', async () => {
        expect(
          await r.read(
            () =>
              document.querySelectorAll('[data-roster-target^="defense-"]')
                .length
          )
        ).equals(9)
      })
      await r.tap('Clear P')
      const jordan = r.player('away', 1)
      const source = `[data-roster-target="roster"] [data-roster-player="${jordan}"]`
      const target = '[data-roster-target="defense-P"]'
      const from = centre(await r.still(source))
      const to = centre(await r.box(target))
      await r.down(from)
      try {
        await r.shown('[data-testid="Roster dragged card"]')
        await r.move(to, 15)
      } finally {
        await r.up()
      }
      await r.shown('[aria-label="Clear P"]')
      await r.gone(source)
      await r.check('pitcher-left-the-bench', async () => {
        expect(
          await r.read(
            (css: string) => document.querySelector(css) != null,
            source
          )
        ).equals(false)
      })
      await r.tap('Clear P')
      await r.shown(source)
      await r.tap('Cancel')
      await r.shown('[aria-label="Clear P"]')
      await r.tap('Back')
      await r.gone('[aria-label="Save Rosters"]')
      await r.rosters('Defense')
      await r.shown('[aria-label="Clear P"]')
      // Players are made on the roster.
      await r.tap('Roster')
      await r.tap('Create Player')
      // The sheet opens with nothing focused: the scorer taps First Name,
      // and Enter takes him through the rest.
      await r.press('[aria-label="First Name"]', 'First Name')
      await focusIs(r, 'First Name')
      await r.type('First Name', 'Alex')
      await r.key('Enter')
      await focusIs(r, 'Last Name')
      await r.type('Last Name', 'Demo')
      await r.key('Enter')
      await focusIs(r, 'Jersey Number')
      await r.type('Jersey Number', '42')
      await r.key('Enter')
      await r.until(
        'the focus past Jersey Number',
        () =>
          document.activeElement !==
          document.querySelector('[aria-label="Jersey Number"]')
      )
      await r.check('placeholder-action-offered', async () => {
        expect(
          await r.read(
            () =>
              document.querySelector(
                '[aria-label="Create Placeholder Player"]'
              ) != null
          )
        ).equals(true)
        // Every change was cancelled, and the player never created.
        await r.scorer.game.settle({ writes: [] })
      })
      await r.scorer.finished()
    }
  }
})
