import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { fieldRef } from '../../../rigs/appFieldIds'
import { rosterPane } from '../../../rigs/rosterPane'
import {
  gone,
  openScoringScreen,
  present,
  type ScoringScreen,
  shown,
  steady,
  tap
} from '../../../rigs/scoring/port/controls-and-layout-b'

/**
 * The roster sheet's player list, at a phone's 390×844: players with a
 * jersey number come first, lowest first, then everyone without one by
 * name, on the Roster and Defense tabs alike; the lineup keeps the order it
 * is built in.
 */

/** Creates a player on the roster sheet's player form. */
async function createPlayer(
  s: ScoringScreen,
  first: string,
  last: string,
  jersey: string
): Promise<void> {
  await tap(s, 'Create Player')
  await shown(s, '[aria-label="First Name"]')
  // Each field is tapped, typed and read back.
  for (const [field, text] of [
    ['First Name', first],
    ['Last Name', last],
    ['Jersey Number', jersey]
  ])
    if (text !== '') await typeIntoField(s.m, fieldRef(field), text)
  await tap(s, 'Create Player')
  await gone(s, '[aria-label="First Name"]')
}

/** The roster list's rows, each without its drag grip. */
async function roster(s: ScoringScreen): Promise<string[]> {
  return await s.page.$$eval(
    '[data-roster-target="roster"] [data-roster-player]',
    nodes => nodes.map(n => String(n.textContent).replace(/^≡/, '').trim())
  )
}

export default defineHarness({
  id: 'scoring/roster-sheet/jersey-order',
  title:
    'The roster sheet lists players by jersey number, with those who have none last',
  kind: 'e2e',
  covers: ['src/app/scoring/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws its field in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'numbered-first-then-by-name': async ctx => {
      const s = await openScoringScreen(ctx, {
        size: { width: 390, height: 844 }
      })
      await tap(s, 'Open scoring menu')
      await tap(s, 'Set Team Rosters')
      // Added out of order, then five placeholders.
      await createPlayer(s, 'Aaron', 'Judge', '')
      await createPlayer(s, 'Mookie', 'Betts', '10')
      await tap(s, 'Create Player')
      await shown(s, '[aria-label="First Name"]')
      await tap(s, 'Create Placeholder Player')
      await shown(s, '[aria-label="Number of placeholder players"]')
      // The wheel shows three counts at a time: 5 is scrolled to its middle,
      // as a scorer turns the wheel to it, then pressed.
      await s.m.evalBrowserScript({
        script: `document.querySelector('[aria-label="Player count 5"]').scrollIntoView({ block: 'center' }); return ''`,
        output: 'wheel'
      })
      await tap(s, 'Player count 5')
      const five = '[aria-label="Player count 5"][aria-selected="true"]'
      await shown(s, five)
      // The list scrolls to the count it was given: it is pressed once there.
      await steady(
        async () => await s.page.$eval(five, n => n.getBoundingClientRect().y),
        'the placeholder count'
      )
      await shown(s, five)
      await tap(s, 'Create')
      await gone(s, '[aria-label="Number of placeholder players"]')
      // Making placeholders closes the player form; Escape only for one
      // still open, since on the roster it would close the editor.
      const closed = await gone(s, '[aria-label="First Name"]', 3000).then(
        () => true,
        () => false
      )
      if (!closed && (await present(s, '[aria-label="First Name"]')))
        await s.m.pressKey({ key: 'escape' })
      await gone(s, '[aria-label="First Name"]')
      // The bench is beside the lineup.
      await tap(s, 'Lineup')
      await rosterPane(s.page, 'Lineup')
      await shown(s, '[data-roster-target="roster"] [data-roster-player]')
      const rows = await roster(s)
      await ctx.checkpoint(
        'roster-by-number',
        {
          readBack: async () => {
            expect(rows).length(2 + 5)
            const numbers = rows.map(row => /^#(\d+)/.exec(row)?.[1])
            const numbered = numbers.filter(number => number != null)
            // Numbers first, lowest first; then everyone without one, by name.
            expect(numbers.slice(0, numbered.length)).deep.equals(numbered)
            expect(numbered.map(Number)).deep.equals(
              [...numbered].map(Number).sort((a, b) => a - b)
            )
            expect(numbered.at(-1)).equals('10')
            const unnumbered = rows.slice(numbered.length)
            expect(unnumbered).deep.equals(
              [...unnumbered].sort((a, b) => a.localeCompare(b))
            )
            expect(unnumbered).includes('Aaron J')
          }
        },
        s.m
      )
      await tap(s, 'Defense')
      await rosterPane(s.page, 'Defense')
      await ctx.checkpoint(
        'defense-same-order',
        {
          readBack: async () => {
            expect(await roster(s)).deep.equals(rows)
          }
        },
        s.m
      )
      await tap(s, 'Lineup')
      await rosterPane(s.page, 'Lineup')
      // The lineup keeps the order it is built in.
      await tap(s, 'Add Mookie B to Lineup')
      await ctx.checkpoint(
        'lineup-build-order',
        {
          readBack: async () => {
            const lineup = await s.page.$$eval(
              '[data-roster-target^="lineup-"][data-roster-player]',
              nodes => nodes.map(n => String(n.textContent))
            )
            expect(lineup.at(-1)).includes('Mookie B')
          }
        },
        s.m
      )
      // Cancel drops the added batter and stays; Back closes the sheet.
      await tap(s, 'Cancel')
      await tap(s, 'Back')
    }
  }
})
