import { expect } from 'chai'

import { GAP_SEEK_WHITE_TILE } from '../../../rigs/streaming/knownAppBugs'
import { gapSeek } from '../../../rigs/streaming/targetedScenarios'
import { defineTargeted } from '../../../rigs/streaming/targetedSpec'

/**
 * Tests the streaming fixes' claims S06 (missing-footage notice), WEB16 (paused seek into a hole) and WEB06 (no moment before the take), on simulated video only.
 * See e2e/tests/streaming/README.md.
 */
export default defineTargeted({
  behaviour: 'gap-seek',
  scenario: 'paused',
  title:
    "A paused seek into a camera's missing footage shows its notice and holds the others at that moment; play resumes every angle; a skip before the take stays inside it",
  minutes: 15,
  covers: ['e2e/rigs/streaming/**', 'src/app/player/**', 'src/common/**'],
  steps: gapSeek,
  // Switched off for app bug #631; delete the entry to run it again.
  disabled: GAP_SEEK_WHITE_TILE,
  judge: ({ failed, steps }) => {
    expect(failed, `watchers that failed a step: see ${steps}`).deep.equals([])
  }
})
