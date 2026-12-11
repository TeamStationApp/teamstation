import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { withField } from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * With neither team's roster readable, scoring opens on the field waiting
 * for a pitcher, with Ball off. Once the rosters read again, leaving and
 * starting scoring from the game's page finds both lineups and takes a pitch.
 */
export default defineHarness({
  id: 'scoring/scoring-load/roster-outage-recovery',
  title: 'Scoring waits out failed roster reads and recovers once they read',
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
  // The outage is the stack's fault server refusing the rosters' reads.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    recovers: async ctx => {
      await withField(
        ctx,
        { size: { width: 1200, height: 900 }, refuse: 'rosters' },
        async f => {
          await f.shown('[aria-label*="Pitcher unassigned"]')
          await f.shown('[aria-label="Ball"][aria-disabled="true"]')
          await f.refuse(null)
          await f.click('Open scoring menu')
          await f.click('Exit Current Game')
          await f.click('Score')
          await f.until(`location.pathname.endsWith('/score-game')`)
          await f.click('Full game scoring')
          await f.until(`location.pathname.endsWith('/score')`)
          await f.shown('[aria-label*="Owls 0 · Hawks 0"]')
          await f.shown('[aria-label*="Batter Jordan K"]')
          await f.click('Ball')
          await f.shown('[aria-label*="1 balls"]')
          await ctx.checkpoint(
            'first-ball',
            {
              readBack: async () => {
                expect(await f.has('[aria-label*="1 balls"]')).equals(true)
              }
            },
            f.session.m
          )
        }
      )
    }
  }
})
