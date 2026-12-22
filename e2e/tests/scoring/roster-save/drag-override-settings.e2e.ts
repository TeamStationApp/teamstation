import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { SAVED_PLAY, type Settlement } from '../../../rigs/scoring/gameWrites'
import { WORLD } from '../../../rigs/scoring/port/rosters-and-defense'
import { waitSaved } from '../../../rigs/scoring/webScorer'
import { openWatchedRosters } from '../../../rigs/watchedScoring'

/**
 * The scorer's round trip on a desktop window: a bench player held and
 * dragged to the top of the lineup takes first place, and Save Rosters
 * makes it an undoable change; Overrides offers no fourth ball and makes
 * two balls the count; Settings' switch-hitter help and its shown count
 * slide up and close with Done; then both changes are undone. The roster,
 * the override and the two undos are each one save, and the page writes
 * nothing else; the game is left with the order it began with.
 */
export default defineHarness({
  id: 'scoring/roster-save/drag-override-settings',
  title:
    'A held lineup drag saves, an override validates its count, and Settings slides up',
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
      const r = await openWatchedRosters(ctx, { width: 1200, height: 900 })
      const { game } = r.scorer
      /** What the stored game holds: `kinds` scored, `order` (1–9) batting. */
      const holds = (
        kinds: string[],
        order: number[]
      ): NonNullable<Settlement['changes']> => ({
        ...SAVED_PLAY,
        'events.currentPlay': after => {
          expect(after.about.atBatIndex).equals(0)
          expect(after.count).include({ balls: 0, strikes: 0, outs: 0 })
          expect(
            after.teamStation.actions.map((action: any) => action.kind)
          ).deep.equals(kinds)
        },
        'lineups.away.current': after => {
          expect(
            after.batters.map((batter: any) => String(batter.gumboId))
          ).deep.equals(order.map(n => r.player('away', n)))
        }
      })
      await r.rosters('Lineup')
      await r.tap('Remove Player 2')
      await r.idle()
      const source = '[aria-label="Add Player 2 to Lineup"]'
      const target = '[data-roster-target="lineup-0"]'
      const from = await r.still(source)
      const to = await r.box(target)
      await r.down({ x: from.x + 20, y: from.y + 15 })
      try {
        // Held until the card lifts, then carried to the lineup's top.
        await r.shown('[data-testid="Roster dragged card"]')
        await r.move({ x: to.x + 20, y: to.y + 15 }, 12)
      } finally {
        await r.up()
      }
      await r.until(
        'Player 2 first in the lineup',
        (css: string) =>
          String(document.querySelector(css)!.textContent).includes('Player 2'),
        [target]
      )
      await r.tap('Save Rosters')
      await r.shown('[aria-label="Undo Set team roster"]')
      await r.check('roster-saved', async () => {
        // A roster is no play: its save leaves the scoring's own mark unset.
        const { 'events.scoringMutation': _play, ...changes } = holds(
          ['roster'],
          [2, 1, 3, 4, 5, 6, 7, 8, 9]
        )
        await game.settle({ writes: [game.saves(1)], changes })
      })
      await r.menu('Overrides')
      await r.shown('[aria-label="Balls 2"]')
      await r.check('no-fourth-ball', async () => {
        expect(
          await r.read(
            () => document.querySelector('[aria-label="Balls 4"]') != null
          )
        ).equals(false)
      })
      await r.tap('Balls 2')
      await r.tap('Apply Override')
      await r.shown('[aria-label*="2 balls 0 strikes"]')
      // Each change is answered before the next, so each is a save of its own.
      await waitSaved(r.scorer)
      await r.menu('Settings')
      await r.tap('Toggle switch-hitter help')
      await r.tap('Reset shown count')
      await r.tap('Done')
      await r.tap('Undo Override game state')
      await waitSaved(r.scorer)
      await r.tap('Undo Set team roster')
      await r.check('no-stray-writes', async () => {
        await game.settle({
          writes: [game.saves(4)],
          changes: holds([], [1, 2, 3, 4, 5, 6, 7, 8, 9])
        })
      })
      await r.scorer.finished()
    }
  }
})
