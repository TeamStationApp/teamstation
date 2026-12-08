import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { statsReader } from '../../../rigs/people/statsPhone'

/**
 * The coach's Box Score tab in the iPhone app, as the `stats-tables`
 * world's reader (a site administrator, and coach of the Valley Pines)
 * reads it: the batting table, wide enough to scroll sideways, keeps its
 * names while the figures scroll. The tab is the app's screen; Safari's
 * run of the legacy module never opened it, so this is the app's alone.
 * The rest of the frozen tables, in the app and in Safari, are
 * `people/stats/frozen-tables`.
 */
export default defineHarness({
  id: 'people/stats/frozen-tables-coach',
  title:
    "The coach's box score keeps its names while the figures scroll, in the iPhone app",
  kind: 'e2e',
  covers: [
    'src/app/components/FrozenNameTable.tsx',
    'src/app/components/StatisticsTable.tsx',
    'src/app/screens/BoxScore.tsx',
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/PlayerStatsTable.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/server/routes/stats.ts'
  ],
  stack: 'isolated',
  fixtures: ['stats-tables'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 2,
  guards: [],
  faults: ['api-500', 'api-hang', 'api-garbage', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'coach-box': async ctx => {
      const { world, phone } = await statsReader(ctx)
      await phone.open(
        `/games/${world.ids.boxScoreGame}/coach/${world.ids.coachTeam}`,
        '.*Box Score.*'
      )
      await phone.m.tapOn({ text: 'Box Score' })
      await phone.m.assertVisible({ text: '.*Batting.*', timeout: 20000 })
      const batting = await phone.sideways('Mookie Betts', 'AVG')
      await ctx.checkpoint('coach-box-score-scrolled', {
        expect: [{ text: 'AVG' }],
        readBack: async () => {
          expect(batting.reached, 'AVG scrolled into view').equals(true)
          expect(batting.held, 'Mookie Betts stays at the left').equals(true)
        }
      })
    }
  }
})
