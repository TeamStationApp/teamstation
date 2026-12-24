import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { SAVED_PLAY } from '../../../rigs/scoring/gameWrites'
import {
  check,
  chooseHit,
  overrideBases,
  present,
  press,
  shown,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'

/**
 * A triple with the bases loaded: each runner reaching home must be called
 * Safe or Out, with no way back. Player 8 is safe, Player 7 is out (the
 * scorer credits a defender, then finishes the defensive play), Player 6 is
 * safe: two runs, and the correction window opens. Once it has closed, the
 * page has sent one save for each step that scores and nothing else.
 */

export default defineHarness({
  id: 'scoring/home-decisions/triple-arrivals',
  title:
    'Every home arrival on a triple is called Safe or Out, and an out credits a defender',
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
    'bases-loaded-triple': async ctx => {
      await withGame(ctx, { watchWrites: true }, async desk => {
        await overrideBases(desk, [
          ['First base', 'Player 6'],
          ['Second base', 'Player 7'],
          ['Third base', 'Player 8']
        ])
        await recordScreen(desk.m, ctx.runDir, 'home-decision', async () => {
          await chooseHit(desk, 'Triple')
          await shown(
            desk,
            '[aria-label="Home plate decision for Player 8"]',
            30000
          )
          await check(desk, 'first-arrival-has-no-back', async () => {
            expect(await present(desk, '[aria-label="Back"]')).equals(false)
          })
          await press(desk, 'Safe')
          await shown(
            desk,
            '[aria-label="Home plate decision for Player 7"]',
            30000
          )
          await press(desk, 'Out')
          await shown(desk, '[aria-label^="Tap or drag the next defender"]')
          await press(desk, 'Finish defensive play')
          await shown(
            desk,
            '[aria-label="Home plate decision for Player 6"]',
            30000
          )
          await press(desk, 'Safe')
        })
        await check(desk, 'two-runs-scored', async () => {
          await shown(desk, '[aria-label="Time to edit play"]', 30000)
          await shown(desk, '[aria-label*="Owls 2 · Hawks 0"]')
        })
        // The window closes by itself after 5 s, which is a save too.
        await shown(desk, '[aria-label*="Batter Player 2"]', 30000)
        await check(desk, 'one-save-a-step', async () => {
          const { game } = desk.scorer
          await game.settle({
            // The override, Triple, its trajectory, Player 8 safe, Player 7
            // out, Player 6 safe, and the window closing.
            writes: [game.saves(7)],
            changes: {
              ...SAVED_PLAY,
              'events.plays': after => {
                expect(after).length(1)
                const { result, runners } = after[0].gumbo
                expect(result.awayScore).equals(2)
                expect(
                  runners
                    .filter((row: any) => row.movement.isOut === true)
                    .map((row: any) => String(row.details.runner.id))
                ).deep.equals([desk.world.ids.away7])
              },
              'events.currentPlay': after => {
                expect(after.about.atBatIndex).equals(1)
                expect(after.count).include({ balls: 0, strikes: 0, outs: 1 })
              },
              'game.awayScore': after => {
                expect(after).equals(2)
              },
              'game.homeScore': after => {
                expect(after).equals(0)
              }
            }
          })
        })
      })
    }
  }
})
