import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { aimLanding, setTrajectory } from '../../../rigs/fieldPointer'
import {
  field,
  fieldReady,
  holds,
  openScoringScreen,
  overrideBases,
  present,
  type ScoringScreen,
  shown,
  tap
} from '../../../rigs/scoring/port/controls-and-layout-b'

/**
 * What the scoring screen refuses and what Undo restores: an incomplete
 * lineup or a cleared pitcher still saves (readiness, not the sheet, holds
 * scoring back until it is repaired); a player standing on a base cannot be
 * made the batter; and a home run taken apart with Undo, its trajectory and
 * then its landing, waits for its landing again with no edit countdown,
 * until Undo takes the home run itself back to an empty count.
 */

/**
 * A swing put in play for a home run: it lands in the stands beyond center,
 * and the trajectory it starts at is accepted.
 */
async function homeRun(s: ScoringScreen): Promise<void> {
  await tap(s, 'Swing in Play')
  await tap(s, 'Home Run')
  await fieldReady(s)
  await shown(s, '[aria-label^="Drag where the ball was hit"]')
  await aimLanding(field(s), 0.5, 0.18)
  await setTrajectory(field(s))
}

/** Whether Save Rosters takes a press. */
async function saveEnabled(s: ScoringScreen): Promise<boolean> {
  return (
    (await s.page.$eval('[aria-label="Save Rosters"]', node =>
      node.getAttribute('aria-disabled')
    )) !== 'true'
  )
}

export default defineHarness({
  id: 'scoring/setup-guards/invalid-setup-and-undo',
  title:
    'Scoring refuses invalid lineups, pitchers and base occupants, and Undo restores a moving play',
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'refuses-and-restores': async ctx => {
      const s = await openScoringScreen(ctx)
      await tap(s, 'Open scoring menu')
      await tap(s, 'Set Team Rosters')
      await tap(s, 'Lineup')
      await tap(s, 'Remove Jordan K.')
      for (let i = 2; i <= 9; i++) await tap(s, `Remove Player ${i}`)
      // Incomplete setup is now saveable; readiness blocks scoring until
      // repaired.
      await ctx.checkpoint(
        'empty-lineup-saveable',
        {
          readBack: async () => {
            expect(await saveEnabled(s)).equals(true)
          }
        },
        s.m
      )
      await tap(s, 'Add Jordan K. to Lineup')
      await tap(s, 'Defense')
      await tap(s, 'Clear P')
      await ctx.checkpoint(
        'no-pitcher-saveable',
        {
          readBack: async () => {
            expect(await saveEnabled(s)).equals(true)
          }
        },
        s.m
      )
      // Cancel shows also over a draft that cannot be scored; Back closes.
      await tap(s, 'Cancel')
      await tap(s, 'Back')
      await overrideBases(s, [['First base', 'Player 6']])
      await tap(s, 'Open scoring menu')
      await tap(s, 'Overrides')
      await tap(s, 'Batter')
      await shown(s, '[aria-label="6. Player 6 #6"]')
      await ctx.checkpoint(
        'runner-cannot-bat',
        {
          readBack: async () => {
            expect(
              await s.page.$eval('[aria-label="6. Player 6 #6"]', node =>
                node.getAttribute('aria-disabled')
              )
            ).equals('true')
          }
        },
        s.m
      )
      await tap(s, 'Cancel')
      await tap(s, 'Cancel')
      await tap(s, 'Undo Override game state')
      await homeRun(s)
      await tap(s, 'Undo 45° Fly Ball')
      await tap(s, 'Undo Home-run landing')
      await shown(s, '[aria-label^="Drag where the ball was hit"]')
      // Past the edit countdown's whole length, the home run still waits
      // for its landing and no countdown has opened.
      await ctx.checkpoint(
        'landing-waits',
        {
          readBack: async () => {
            await holds(async () => {
              expect(
                await present(s, '[aria-label^="Drag where the ball was hit"]')
              ).equals(true)
              expect(
                await present(s, '[aria-label="Time to edit play"]')
              ).equals(false)
            }, 11000)
          }
        },
        s.m
      )
      await tap(s, 'Undo Home Run')
      await ctx.checkpoint(
        'count-restored',
        {
          readBack: async () => {
            await shown(
              s,
              '[aria-label*="0 balls 0 strikes 0 outs · Pitches 0"]'
            )
          }
        },
        s.m
      )
    }
  }
})
