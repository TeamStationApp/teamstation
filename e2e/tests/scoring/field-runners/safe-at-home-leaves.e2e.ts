import { defineHarness } from '../../../core/spec'
import {
  dragHomeSafe,
  noHandleAtHome,
  onlyOffense,
  overrideBases,
  PHONE,
  playerId,
  READY,
  runnerNearBase,
  scoreLine,
  single,
  until,
  withScoring
} from '../../../rigs/scoring/port/offline'

/**
 * A runner dragged home and called safe scores and leaves the field, and
 * is still gone after the next pitch: only the batter, now on first, and
 * the next batter are left on the offense.
 */
export default defineHarness({
  id: 'scoring/field-runners/safe-at-home-leaves',
  title: 'A runner dragged home and called safe leaves the field for good',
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
    'gone-after-next-pitch': async ctx => {
      await withScoring(
        ctx,
        { path: game => `/games/${game}/score`, size: PHONE },
        async s => {
          await s.shown('canvas[data-field-ready="true"]', 30000)
          const field = s.field()
          await overrideBases(s, [['Second base', 'Player 7']])
          await single(s)
          await s.shown('[aria-label="Time to edit play"]', 30000)
          await until(
            async () => await runnerNearBase(field, 3),
            'runner near 3: expected true',
            6000,
            100
          )
          // Drag him home and drop him on Safe.
          await dragHomeSafe(s)
          await s.shown(scoreLine(1), 30000)
          await s.tap('Finish at-bat')
          await s.shown('[aria-label*="Batter Player 2"]', 30000)
          // The batter on first and the next batter; Player 7 is gone.
          const left = [playerId(s.world, 101), playerId(s.world, 102)]
          await onlyOffense(field, left)
          await noHandleAtHome(s, 1)
          await s.shown(READY, 30000)
          await s.tap('Ball')
          await s.shown(
            '[aria-label*="1 balls 0 strikes 1 outs"], [aria-label*="1 balls 0 strikes 0 outs"]',
            30000
          )
          await s.shot('safe-at-home-next-play-after')
          await ctx.checkpoint('still-gone-after-pitch', {
            readBack: async () => {
              await onlyOffense(field, left)
              await s.shown(scoreLine(1), 1000)
            }
          })
        }
      )
    }
  }
})
