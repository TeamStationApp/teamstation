import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  LINEUP_SCENARIOS,
  lineupScreen,
  runLineupScenario,
  scenarioOf
} from '../lineup-dictation/lineupScreen'

/**
 * A pinch runner staged on the roster sheet by dictation (the stand-in
 * recogniser and the scripted model say "Freeman runs for Judge."), while
 * another scorekeeper ends the half and leaves nobody on first. From a
 * player's Settings opened over the sheet, the Home tab asks to save or
 * discard; the Save is refused, and the question comes back with the reason
 * over a lit Save; Discard then leaves. The steps are `lineupScreen.ts`'s.
 */
export default defineHarness({
  id: 'scoring/roster-sheet/leave-refused',
  title:
    'A roster Save refused while leaving from a player’s Settings asks again and says why',
  kind: 'e2e',
  covers: [
    'src/app/components/UnsavedChangesModal.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/RosterEditor.tsx'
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
    LINEUP_SCENARIOS.refused.map(title => {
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
