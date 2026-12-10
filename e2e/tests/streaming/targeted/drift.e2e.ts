import { expect } from 'chai'

import { IPAD_TILE_DRIFT } from '../../../rigs/streaming/knownAppBugs'
import { drift } from '../../../rigs/streaming/targetedScenarios'
import { defineTargeted } from '../../../rigs/streaming/targetedSpec'

/**
 * Tests the streaming fixes' claims IPADSYNC08 (sub-second drift) and S10 (30-minute alignment), on simulated video only.
 * See e2e/tests/streaming/README.md.
 */
export default defineTargeted({
  behaviour: 'drift',
  scenario: '30min',
  title:
    'For 30 minutes every watcher shows the angles within 500 ms of each other, by their burned-in clocks',
  minutes: 36,
  covers: ['e2e/rigs/streaming/**', 'src/app/player/**'],
  steps: drift,
  // Switched off for app bug #635 (iPad); delete the entry to run it again.
  disabled: IPAD_TILE_DRIFT,
  judge: ({ failed, steps }) => {
    expect(failed, `watchers that failed a step: see ${steps}`).deep.equals([])
  }
})
