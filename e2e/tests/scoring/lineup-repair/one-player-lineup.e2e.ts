import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  check,
  chooseHit,
  fromMenu,
  gone,
  labelled,
  present,
  press,
  reach,
  shown,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'

/**
 * The Owls bat a lineup of one. Once his single's correction window runs
 * out, the next batter is the one on base, and the screen says so. The
 * scorer repairs it: a new player, Mike T, added and made the next batter.
 * Undo takes the roster change back (the screen says the next batter is on
 * base again), and the hit itself is still on this screen's history, though
 * the roster was read again from the server.
 */

const MIKE = '[aria-label*="Batter Mike T"]'
const ON_BASE = '[aria-label^="Next batter is on base."]'

export default defineHarness({
  id: 'scoring/lineup-repair/one-player-lineup',
  title:
    'A one-player lineup is repaired after the correction window, and the repair undone',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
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
    'repaired-after-window-and-undone': async ctx => {
      await withGame(ctx, {}, async desk => {
        await fromMenu(desk, 'Set Team Rosters')
        await press(desk, 'Lineup')
        for (let i = 2; i <= 9; i++) await press(desk, `Remove Player ${i}`)
        await press(desk, 'Save Rosters')
        await press(desk, 'Accept Lineup')
        await chooseHit(desk, 'Single')
        await check(desk, 'next-batter-on-base', async () => {
          await shown(desk, ON_BASE, 30000)
        })
        await fromMenu(desk, 'Set Team Rosters')
        await press(desk, 'Roster')
        await press(desk, 'Create Player')
        await shown(desk, labelled('First Name'))
        await desk.scorer.press(labelled('First Name'), 'First Name')
        await desk.scorer.type('Mike')
        await desk.scorer.press(labelled('Last Name'), 'Last Name')
        await desk.scorer.type('Trout')
        await press(desk, 'Create Player')
        // The player sheet slides away over the tabs first.
        await gone(desk, labelled('First Name'))
        await press(desk, 'Lineup')
        // His row is the roster's last, under the sheet's footer.
        await reach(desk, 'Add Mike T to Lineup')
        await press(desk, 'Add Mike T to Lineup')
        await reach(desk, 'Next batter Mike T')
        await press(desk, 'Next batter Mike T')
        await press(desk, 'Save Rosters')
        await check(desk, 'repaired', async () => {
          await shown(desk, MIKE)
          expect(await present(desk, MIKE)).equals(true)
        })
        await press(desk, 'Undo Set team roster')
        await check(desk, 'repair-undone', async () => {
          await shown(desk, ON_BASE)
        })
        await press(desk, 'Undo 45° Fly Ball')
        await check(desk, 'hit-undone', async () => {
          await shown(
            desk,
            '[aria-label^="Drag up and down for ball trajectory."]'
          )
        })
      })
    }
  }
})
