import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { rosterPane } from '../../../rigs/rosterPane'
import {
  filmed,
  normalMotion,
  rest,
  sampleStep,
  slowMotion
} from '../../../rigs/scoring/motionSteps'
import {
  focused,
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'
import { SAVED_ROSTERS } from '../../../rigs/scoring/savedRosters'

/**
 * Create Player on the full-screen roster: a player named, numbered 07,
 * throwing left, batting both ways and playing P and DH is saved with Save
 * and Create Another, which says a player with no name needs one, then
 * empties and refocuses the form with batting back to right; Escape closes
 * only the player form; his bench card reads #07 Mookie B on the away team
 * and not the home team. Saved, then undone,
 * he leaves the batting order but stays on the bench, named in full from
 * the server. No write is one the screen makes only by mistake.
 */

/** What Create Player says of a player with no name. */
const NO_NAME = 'Enter a player name.'

const present = async (r: Rosters, css: string): Promise<boolean> =>
  await r.read(
    (selector: string) => document.querySelector(selector) != null,
    css
  )

export default defineHarness({
  id: 'scoring/roster-players/detailed-player',
  title:
    'Create Player saves a detailed player and Escape closes only the player form',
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
    'desktop-window': async ctx => {
      const r = await openRosters(
        ctx,
        { width: 1200, height: 900 },
        { watchWrites: true }
      )
      await r.rosters()
      await r.tap('Create Player')
      // Saved with no name, the form says so, until a name is typed.
      const said = async (shown: boolean): Promise<void> => {
        await r.until(
          shown ? 'the name asked for' : 'the message gone',
          (text: string, wanted: boolean) =>
            document.body.innerText.includes(text) === wanted,
          [NO_NAME, shown]
        )
      }
      const unnamed = async (): Promise<void> => {
        await r.tap('Save and Create Another Player')
        await said(true)
      }
      const named = async (): Promise<void> => {
        await r.press('[aria-label="First Name"]', 'First Name')
        await focused(r, '[aria-label="First Name"]')
        await r.type('First Name', 'M')
        await said(false)
      }
      await r.shown('[aria-label="First Name"]')
      await filmed(ctx, r.m, 'sheet-error-motion.mp4', async () => {
        await unnamed()
        await rest()
        await named()
      })
      // The same again, measured, on a form opened afresh.
      await r.key('Escape')
      await r.gone('[aria-label="First Name"]')
      await r.tap('Create Player')
      await r.shown('[aria-label="First Name"]')
      await slowMotion(r.page)
      await sampleStep(ctx, r.page, 'the error grows in', unnamed)
      await sampleStep(ctx, r.page, 'the error shrinks out', named)
      await normalMotion(r.page)
      await r.key('Escape')
      await r.gone('[aria-label="First Name"]')
      await r.tap('Create Player')
      for (const [field, value] of [
        ['First Name', 'Mookie'],
        ['Last Name', 'Betts'],
        ['Jersey Number', '07']
      ]) {
        await r.press(`[aria-label="${field}"]`, field)
        await focused(r, `[aria-label="${field}"]`)
        await r.type(field, value)
      }
      await r.tap('Throws L')
      await r.tap('Bats S')
      await r.tap('Player position P')
      await r.tap('Player position DH')
      await r.tap('Save and Create Another Player')
      await r.until('an empty First Name focused', () => {
        const first = document.querySelector<HTMLInputElement>(
          '[aria-label="First Name"]'
        )
        if (first == null) return false
        return document.activeElement === first && first.value === ''
      })
      await r.check('form-reset', async () => {
        expect(
          await r.read(() =>
            document
              .querySelector('[aria-label="Bats R"]')!
              .getAttribute('aria-selected')
          )
        ).equals('true')
      })
      await r.key('Escape')
      await r.gone('[aria-label="First Name"]')
      await r.shown('[aria-label="Create Player"]')
      await r.check('only-the-form-closed', async () => {
        expect(await present(r, '[aria-label="Create Player"]')).equals(true)
      })
      const added = '[aria-label="Add Mookie B to Lineup"]'
      await r.tap('Lineup')
      await rosterPane(r.page, 'Lineup')
      // The bench draws the saved player a moment after its tab comes.
      await r.shown(added)
      await r.check('saved-player-row', async () => {
        expect(
          await r.read(
            (css: string) => String(document.querySelector(css)!.textContent),
            added
          )
        ).includes('#07 Mookie B')
      })
      await r.tap('Home Team')
      await r.until(
        'no Mookie B on the home team',
        (css: string) => document.querySelector(css) == null,
        [added]
      )
      await r.tap('Away Team')
      await r.tap('Save Rosters')
      await r.tap('Undo Set team roster')
      await r.rosters('Lineup')
      // Undo takes him out of the game's order; the team player remains, on
      // the bench, named in full by the server (Mookie Betts).
      await r.shown('[aria-label^="Add Mookie B"][aria-label$=" to Lineup"]')
      await r.check('undo-keeps-him-on-the-bench', async () => {
        expect(await present(r, '[aria-label^="Reorder Mookie B"]')).equals(
          false
        )
        expect(
          await present(
            r,
            '[aria-label^="Add Mookie B"][aria-label$=" to Lineup"]'
          )
        ).equals(true)
      })
      await r.tap('Back')
      await r.check('only-its-writes', async () => {
        const { game } = r.scorer
        const roster = `/api/v1/teams/${r.world.ids.awayTeam}/roster-players`
        await game.settle({
          writes: [
            // The one form saved with a name.
            { method: 'POST', path: roster, count: 1 },
            // Save Rosters and its Undo.
            game.saves(2)
          ],
          changes: {
            ...SAVED_ROSTERS,
            awayRoster: (after: any[], before: any[]) => {
              expect(after).length(before.length + 1)
              const made = after.find(
                ({ userId }) => !before.some(one => one.userId === userId)
              )
              expect(made).include({ jersey: '07', shortName: 'Mookie Betts' })
            },
            // What the server tells the model to call each rostered player.
            'events.modelNames': (after, before) => {
              const was = Object.entries(before)
              expect(Object.entries(after)).length(was.length + 1)
              expect(after).include(before)
              expect(Object.values(after)).includes('Mookie B.')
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
