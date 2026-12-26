import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness } from '../../../core/spec'
import { until, withScoring } from '../../../rigs/scoring/port/offline'

/**
 * The browser warns before the page unloads while a queued edit waits, even
 * away from scoring, and no longer once it is sent. The edit is a team
 * player saved with no connection: a team edit, nothing scored.
 */

const FIRST_NAME = '[aria-label="First Name"]'

/** The First Name field's value. */
const firstName = `(document.querySelector('${FIRST_NAME}') || {}).value`

export default defineHarness({
  id: 'scoring/offline/unload-warning',
  title:
    'The page warns before unloading while a queued edit waits, and not once it is sent',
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
  minutes: 5,
  guards: [],
  // The unreachable server is set by the scenario itself.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'queued-team-edit': async ctx => {
      await withScoring(
        ctx,
        { path: game => `/games/${game}/score` },
        async s => {
          await s.shown('canvas')
          // The rosters and the new player's sheet open first, while the
          // server answers.
          await s.tap('Open scoring menu')
          await s.tap('Set Team Rosters')
          await s.tap('Create Player')
          await s.shown(FIRST_NAME)
          await s.hang(true)
          await s.scorer.press(FIRST_NAME, 'First Name')
          await s.scorer.type('Mookie')
          await s.scorer.press('[aria-label="Last Name"]', 'Last Name')
          await s.scorer.type('Betts')
          await s.tap('Save and Create Another Player')
          // Saved: the sheet is cleared for another player.
          await s.page.waitForFunction(`${firstName} === ''`, {
            timeout: 10000
          })
          await s.key('escape')
          await s.gone(FIRST_NAME)
          // The player is queued, but his place on this game's roster is not
          // saved: the rosters ask before they close.
          await s.key('escape')
          await s.tap('Discard')
          await s.gone('[aria-label="Create Player"]')
          await s.tap('Open scoring menu')
          await s.tap('Exit Current Game')
          await s.at(s.path())
          const asked = await s.unloadAsked()
          console.log('Leave warning with the player queued:', asked)
          await ctx.checkpoint('warned-while-queued', {
            readBack: async () => {
              expect(asked, 'a beforeunload while the player waits').equals(
                true
              )
            }
          })

          // The connection back: the player is sent, and nothing more is asked.
          await s.hang(false)
          await ctx.checkpoint('player-sent', {
            readBack: async () => {
              await eventually(
                async () => {
                  expect(
                    (await s.createdPlayers()).some(name =>
                      name.startsWith('Mookie')
                    ),
                    'the player reached the server'
                  ).equals(true)
                },
                30000,
                500
              )
            }
          })
          // The page lets the edit go when the server's answer comes back, a
          // moment after the row lands; each ask it declines keeps the page.
          await ctx.checkpoint('no-warning-once-sent', {
            readBack: async () => {
              await until(
                async () => !(await s.unloadAsked()),
                'nothing waits: the leave warning stayed after the player was sent',
                30000
              )
            }
          })
        }
      )
    }
  }
})
