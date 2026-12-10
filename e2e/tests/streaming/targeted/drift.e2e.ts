import { expect } from 'chai'

import { drift } from '../../../rigs/streaming/targetedScenarios'
import { defineTargeted } from '../../../rigs/streaming/targetedSpec'

/**
 * Tests the streaming fixes' claims IPADSYNC08 (sub-second drift) and S10 (30-minute alignment), on simulated video only.
 * The iPad is allowed 750 ms while app bug #635 is open (`IPAD_TILE_DRIFT`).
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
  judge: ({ failed, steps }) => {
    expect(failed, `watchers that failed a step: see ${steps}`).deep.equals([])
  }
})
