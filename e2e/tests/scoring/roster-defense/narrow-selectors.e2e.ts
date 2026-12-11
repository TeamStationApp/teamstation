import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  openRosters,
  type Rosters,
  seedSql,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'

/**
 * The roster sheet's Defense tab on narrow windows, with the away team's
 * long name (Demo Northern Hawks) and a runner on first who is the only
 * player left in the lineup: the team and mode selectors fit inside the
 * 16-point margins without overlapping at 320 and 390 wide, and with the
 * pitcher cleared the roster error shows whole (no ellipsis, nothing cut),
 * with Cancel on screen, down to 320 × 238.
 */

const SELECTORS = ['Away Team', 'Home Team', 'Lineup', 'Defense']

/** Waits until the selectors stop moving, then answers their spans. */
async function selectorSpans(
  r: Rosters
): Promise<Array<{ x: number; right: number }>> {
  for (const label of SELECTORS) await r.still(`[aria-label="${label}"]`)
  return await r.read((labels: string[]) => {
    return labels.map(label => {
      const b = document
        .querySelector(`[aria-label="${label}"]`)!
        .getBoundingClientRect()
      return { x: b.x, right: b.right }
    })
  }, SELECTORS)
}

export default defineHarness({
  id: 'scoring/roster-defense/narrow-selectors',
  title:
    'Narrow defense selectors fit their margins and the roster error shows whole',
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
    'long-team-name-runner-on-first': async ctx => {
      const r = await openRosters(
        ctx,
        { width: 320, height: 400 },
        {},
        async world => {
          await seedSql(ctx, 'update teams set name = $1 where id = $2', [
            'Demo Northern Hawks',
            world.ids.awayTeam
          ])
        }
      )
      // Player 2 on first, through Overrides.
      await r.menu('Overrides')
      await r.tap('First base')
      await r.press(
        '[aria-label="Choose First base Player 2"]:not([aria-disabled="true"]), [aria-label^="Choose First base Player 2 #"]:not([aria-disabled="true"])',
        'Choose First base Player 2'
      )
      await r.tap('Apply Override')
      await r.shown('[aria-label="Undo Override game state"]')
      await r.rosters('Lineup')
      // Everybody but the runner out of the lineup.
      const removals = await r.read(() =>
        Array.from(document.querySelectorAll('[aria-label^="Remove "]'))
          .map(node => node.getAttribute('aria-label')!)
          .filter(label => label !== 'Remove Player 2')
      )
      for (const label of removals) await r.tap(label)
      await r.tap('Defense')
      for (const width of [320, 390]) {
        await r.web.resize({ width, height: 400 })
        const spans = await selectorSpans(r)
        await r.check(`selectors-fit-${width}`, async () => {
          for (let i = 0; i < spans.length; i++) {
            expect(spans[i].x, SELECTORS[i]).at.least(16)
            expect(spans[i].right, SELECTORS[i]).at.most(width - 16 + 1)
            if (i > 0)
              expect(spans[i].x, SELECTORS[i]).at.least(spans[i - 1].right - 1)
          }
        })
      }
      await r.tap('Clear P')
      for (const viewport of [
        { width: 390, height: 400 },
        { width: 320, height: 238 }
      ]) {
        await r.web.resize(viewport)
        await r.until('every position inside the field', () => {
          const f = document
            .querySelector('[data-testid="Defensive field"]')!
            .getBoundingClientRect()
          return Array.from(
            document.querySelectorAll('[data-roster-target^="defense-"]')
          ).every(node => {
            const b = node.getBoundingClientRect()
            return b.y >= f.y && b.bottom <= f.bottom + 1
          })
        })
        await r.check(
          `whole-error-${viewport.width}x${viewport.height}`,
          async () => {
            const error = await r.read(() => {
              const node = document.querySelector('[role="alert"]')!
              return {
                text: node.textContent,
                width: node.clientWidth,
                scroll: node.scrollWidth,
                style: getComputedStyle(node).textOverflow
              }
            })
            expect(error.text).equals(
              'Choose a next batter in the lineup who is not already on base.'
            )
            expect(error.scroll).at.most(error.width + 1)
            expect(error.style).not.equals('ellipsis')
            expect(
              (await r.box('[aria-label="Cancel"]')).y +
                (await r.box('[aria-label="Cancel"]')).height
            ).at.most(viewport.height + 1)
          }
        )
      }
    }
  }
})
