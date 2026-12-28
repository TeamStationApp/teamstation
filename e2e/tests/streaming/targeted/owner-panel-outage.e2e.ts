import { expect } from 'chai'

import { ownerPanelOutage } from '../../../rigs/streaming/targetedScenarios'
import { defineTargeted } from '../../../rigs/streaming/targetedSpec'

/**
 * Tests the streaming fixes' claims WEB11 (camera panel stuck after an unanswered read) through an outage, on simulated video only.
 * See e2e/tests/streaming/README.md.
 */
export default defineTargeted({
  behaviour: 'owner-panel-outage',
  scenario: 'unanswered-reads',
  title:
    "The owner's camera panel goes on asking while none of its reads is answered, and shows the ended camera once one is, without a reload",
  minutes: 6,
  covers: [
    'e2e/rigs/streaming/**',
    'src/app/stream/**',
    'src/app/readUntilAnswered.ts',
    'src/app/hooks/useReadUntilAnswered.ts'
  ],
  steps: ownerPanelOutage,
  judge: ({ failed, steps }) => {
    expect(failed, `watchers that failed a step: see ${steps}`).deep.equals([])
  }
})
