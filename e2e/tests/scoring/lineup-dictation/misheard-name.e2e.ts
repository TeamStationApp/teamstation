import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  LINEUP_SCENARIOS,
  lineupScreen,
  runLineupScenario,
  scenarioOf
} from './lineupScreen'

/**
 * A substitution whose player the recogniser misheard, said on the scoring
 * screen: the stand-in recogniser hears "Bets pinch hits." and the scripted
 * model names the pinch hitter "Bets", as Claude Haiku did when the real
 * recogniser misheard Betts. The app takes the one rostered player a single
 * letter from that name, and S3's steps follow: Betts staged in the due
 * batter's slot, saved, and batting. The steps are `lineupScreen.ts`'s.
 */
export default defineHarness({
  id: 'scoring/lineup-dictation/misheard-name',
  title:
    'A dictated substitution with a misheard name stages the one player it nearly names',
  kind: 'e2e',
  covers: [
    'src/app/scoring/dictatedRoster.ts',
    'src/common/scoring/rosterCommands.ts'
  ],
  stack: 'isolated',
  fixtures: ['lineup-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: the Mac's Chrome, with its GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  // The stand-in recogniser and model, which hear and answer as scripted.
  services: ['dictation-model'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: Object.fromEntries(
    LINEUP_SCENARIOS.misheard.map(title => {
      const name = scenarioOf(title)
      return [
        name,
        async ctx => {
          const suite = lineupScreen(ctx)
          expect([...suite.tests.keys()], 'the suite runs this test').includes(
            name
          )
          await runLineupScenario(suite, name)
        }
      ]
    })
  )
})
